// svg-annotate.js: builds the final, exportable SVG following the annotation format proposed by
// S. Rosmorduc for JSesh (data-jsesh-* attributes, <jsesh:mdc> in <metadata>), plus an optional
// project layer under the "statbs21d" prefix (data-statbs21d-* attributes, <statbs21d:*> elements).
//
//   <svg xmlns:jsesh="https://jsesh.qenherkhopeshef.org/ns/svg" xmlns:statbs21d="https://statbs21d.github.io/ns/svg" ...>
//     <metadata>
//       <jsesh:mdc>…MdC of the exported text…</jsesh:mdc>
//       <statbs21d:source>Papyrus Leiden T 3</statbs21d:source>          (project layer, optional)
//       <statbs21d:spell>Book of the Dead spell 25</statbs21d:spell>
//       <statbs21d:transcriber>…</statbs21d:transcriber>
//       <statbs21d:orientation>horizontal-retrograde</statbs21d:orientation>
//       <statbs21d:signs format="application/json">…</statbs21d:signs>     (sign table, optional)
//     </metadata>
//     <g data-jsesh-code="D21" data-jsesh-sid="8" data-statbs21d-input="ra" data-statbs21d-input-type="mnemonic">
//       <path d="…" fill="#000000" transform="…"/>
//     </g>
//
// Rules (from the proposal and the project's additions, as agreed with S. Rosmorduc):
//   - only real signs (hieroglyphs) get a <g> with data-jsesh-* attributes; philological marks and other
//     drawings stay plain paths, but the project layer MAY describe them with data-statbs21d-kind / -mark.
//     When the project layer is enabled (default in this exporter) the kind is always written, so a
//     consumer can tell "glyph" from "philological-mark" from "point" without parsing the metadata;
//   - an attribute is absent when it does not apply (no sid → no data-jsesh-sid). The absence of
//     data-jsesh-sid is the canonical signal for "this element is not a numbered glyph";
//   - data-jsesh-code is always the canonical Gardiner code; what was typed, when it differs, goes in
//     data-statbs21d-input (+ data-statbs21d-input-type="mnemonic"), so queries on the code stay stable;
//   - multi-word values in data-* attributes are always space-separated (never comma-separated), so
//     [data-jsesh-type~="det"] is the canonical selector for "contains the word det";
//   - sids are data-* attributes, never XML ids (two SVGs in one page, or in one Inkscape drawing, must
//     not clash). In "flat" structure (for vector editors such as CorelDRAW/Inkscape) each sign becomes
//     a single <path> that carries the same attributes plus id="<code>-<sid>" and name="<code>"; the
//     id form <code>-<sid> is the one requested by STaTbS21D for CorelDRAW layer management.
//
// NOTE: JSesh does not number signs yet. With `numberSigns`, sid = position of the glyph in reading order;
// in real JSesh exports it will be the persistent \sid stored in the MdC.

import { flattenSvg } from "./svg-export.js";

export const NS = {
  svg: "http://www.w3.org/2000/svg",
  jsesh: "https://jsesh.qenherkhopeshef.org/ns/svg",
  statbs21d: "https://statbs21d.github.io/ns/svg", // placeholder URI until agreed with the JSesh author
  xmlns: "http://www.w3.org/2000/xmlns/",
};
export const FORMAT_VERSION = 3;

const INTERNAL_ATTRIBUTES = /^(class|name|id|mdc:code|data-mdc.*)$/;
const RUBRUM_RE = /^#?f00(000)?$|^red$/i;

/** Assigns `line` (1, 2, …) to every sign from its vertical position. Returns the number of lines. */
export function groupLines(signs) {
  const order = [...signs].sort((a, b) => a.y - b.y || a.index - b.index);
  let end = null;
  let n = 0;
  for (const s of order) {
    if (end !== null && s.y < end - 0.5) end = Math.max(end, s.y + s.height);
    else { end = s.y + s.height; n += 1; }
    s.line = n;
  }
  return n;
}

const clean = (line = "") => line.replace(/^\+[bi]/, "").replace(/\+s(-!)?$/, "").replace(/\\\+/g, "+").trim();

/** Provenance fields for the project layer, from a parsed .gly (see parseGly) and its file name. */
export function provenanceFromGly(parsed, { fileName = "" } = {}) {
  const title = clean(parsed.skipped?.find((l) => l.startsWith("+b")));
  const typedBy = (/Typed by (.*)$/.exec(clean(parsed.skipped?.find((l) => l.startsWith("+i")))) ?? [])[1] ?? "";
  const spell = (/Book of the Dead spell \S+/i.exec(title) ?? [])[0] ?? "";
  const source = spell ? title.slice(0, title.indexOf(spell)).replace(/[\s.]+$/, "") : title;
  const { direction, orientation } = parsed.settings ?? {};
  return {
    source,
    spell,
    tm: (/TM[ _](\d+)/.exec(fileName) ?? [])[1] ?? "",
    transcriber: typedBy,
    orientation: orientation ? `${orientation}${direction === "rtl" ? "-retrograde" : ""}` : "",
  };
}

/**
 * Builds the exportable SVG text.
 *   svgText     SVG produced by the patched JSesh-js (or already flattened, with `flat: true`)
 *   options.mdc          MdC of the exported text (goes in <jsesh:mdc>)
 *   options.provenance   project layer: { source, spell, tm, transcriber, orientation } (null = no project layer)
 *   options.structure    "group" (a <g> per sign, as in the proposal) | "flat" (a <path> per sign)
 *   options.numberSigns  write data-jsesh-sid (reading-order numbers)
 *   options.typed        record the typed token when it differs from the code
 *   options.signTable    add the JSON sign table (<statbs21d:signs>) to <metadata>
 */
export function exportSvg(svgText, { mdc = "", provenance = null, structure = "group", numberSigns = true, typed = true, signTable = true, flat = false } = {}) {
  const root = new DOMParser().parseFromString(flat ? svgText : flattenSvg(svgText), "image/svg+xml").documentElement;
  const doc = root.ownerDocument;
  const old = root.querySelector("metadata");
  const internal = old ? JSON.parse(old.textContent) : { signs: [] };
  const signs = internal.signs;
  groupLines(signs);
  const projectLayer = provenance !== null && provenance !== undefined;

  root.removeAttribute("xmlns:mdc");
  root.setAttributeNS(NS.xmlns, "xmlns:jsesh", NS.jsesh);
  if (projectLayer || signTable) root.setAttributeNS(NS.xmlns, "xmlns:statbs21d", NS.statbs21d);

  const element = (ns, name, text, attrs = {}) => {
    const el = doc.createElementNS(ns, name);
    if (text != null) el.textContent = text;
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };

  const isRubrum = (el, sign) =>
    Boolean(sign.rubrum) || RUBRUM_RE.test(el.getAttribute("fill") ?? "");

  // --- signs ---------------------------------------------------------------------------
  let sid = 0;
  for (const el of [...root.querySelectorAll("[data-mdc-index]")]) {
    const sign = signs[Number(el.getAttribute("data-mdc-index"))];
    for (const a of [...el.attributes]) if (INTERNAL_ATTRIBUTES.test(a.name)) el.removeAttribute(a.name);
    const attrs = {};
    if (sign.kind === "glyph") {
      sid += 1;
      sign.sid = sid;
      attrs["data-jsesh-code"] = sign.code;
      if (numberSigns) attrs["data-jsesh-sid"] = String(sid);
      if (typed && sign.input !== sign.code) {
        attrs["data-statbs21d-input"] = sign.input;
        attrs["data-statbs21d-input-type"] = "mnemonic";
      }
      if (projectLayer) {
        attrs["data-statbs21d-line"] = String(sign.line);
        if (isRubrum(el, sign)) attrs["data-statbs21d-rubrum"] = "true";
      }
      if (structure === "flat") {
        // CorelDRAW-friendly id: <code>-<sid> (requested by STaTbS21D).
        // The sid is present even when numberSigns is false, because the id needs it.
        const flatSid = sign.sid ?? sid;
        el.setAttribute("id", `${sign.code}-${flatSid}`);
        el.setAttribute("name", sign.code);
        for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      } else {
        const g = doc.createElementNS(NS.svg, "g");
        for (const [k, v] of Object.entries(attrs)) g.setAttribute(k, v);
        el.replaceWith(g);
        g.append(el);
      }
    } else {
      // Plain path (as in the proposal). The project layer records its kind (and mark, if known) so
      // that consumers can tell it apart from a glyph without parsing the metadata.
      if (projectLayer) {
        el.setAttribute("data-statbs21d-kind", sign.kind);
        if (sign.mark) el.setAttribute("data-statbs21d-mark", sign.mark);
        if (isRubrum(el, sign)) el.setAttribute("data-statbs21d-rubrum", "true");
      }
    }
  }

  // --- metadata ------------------------------------------------------------------------
  old?.remove();
  const metadata = doc.createElementNS(NS.svg, "metadata");
  metadata.append(element(NS.jsesh, "jsesh:mdc", mdc));
  if (projectLayer) {
    for (const key of ["source", "spell", "tm", "transcriber", "orientation"]) {
      if (provenance[key]) metadata.append(element(NS.statbs21d, `statbs21d:${key}`, String(provenance[key])));
    }
  }
  if (signTable) {
    const table = signs.map((s) => {
      const { fill, rubrum, ...rest } = s;
      return { ...rest, ...(rubrum || RUBRUM_RE.test(fill ?? "") ? { rubrum: true } : {}) };
    });
    const json = JSON.stringify({
      version: FORMAT_VERSION,
      signCount: signs.length,
      glyphCount: signs.filter((s) => s.kind === "glyph").length,
      signs: table,
    });
    metadata.append(element(NS.statbs21d, "statbs21d:signs", json, { format: "application/json", count: String(signs.length) }));
  }
  const title = root.querySelector("title");
  if (title) title.after(metadata); else root.prepend(metadata);

  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(root)}\n`;
}

/** Shortens long path data and puts each element on its own line, for display. */
export function prettyExcerpt(svg, maxChars = 3200) {
  const pretty = svg
    .replace(/<title>[\s\S]*?<\/title>/, "<title>…</title>")
    .replace(/<statbs21d:signs([^>]*)>[\s\S]*?<\/statbs21d:signs>/, "<statbs21d:signs$1>{…JSON sign table…}</statbs21d:signs>")
    .replace(/ d="[^"]{40,}"/g, ' d="…"')
    .replace(/(<(?:g|path|metadata|jsesh:|statbs21d:|title)\b)/g, "\n$1")
    .replace(/\n{2,}/g, "\n")
    .trim();
  return pretty.length > maxChars ? `${pretty.slice(0, maxChars)}\n…` : pretty;
}

/** Consistency checks on an exported SVG. Returns [{ ok, text }]. */
export function validate(svg, { glyphCount, mdc } = {}) {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const report = [];
  const add = (ok, text) => report.push({ ok, text });
  add(!doc.querySelector("parsererror"), "Well-formed XML");
  const carriers = [...doc.querySelectorAll("[data-jsesh-code]")];
  if (glyphCount != null) add(carriers.length === glyphCount, `${carriers.length} annotated signs = ${glyphCount} glyphs in the text`);
  const sids = carriers.map((e) => e.getAttribute("data-jsesh-sid")).filter(Boolean);
  if (sids.length) add(new Set(sids).size === sids.length, "Every data-jsesh-sid is unique");
  // Flat ids follow <code>-<sid>; the previous form mdc-<sid>-<code> is accepted too for compatibility.
  const ids = [...doc.querySelectorAll("[id]")].map((e) => e.getAttribute("id"));
  add(new Set(ids).size === ids.length, ids.length ? `${ids.length} XML ids, all unique` : "No XML ids (sids are data-* attributes, as in the proposal)");
  add(!doc.querySelector("use, defs"), "No <use> / <defs>: opens in Inkscape and CorelDRAW");
  const node = doc.getElementsByTagNameNS(NS.jsesh, "mdc")[0];
  add(!!node && (mdc == null || node.textContent === mdc), "<jsesh:mdc> gives back the original MdC");
  return report;
}