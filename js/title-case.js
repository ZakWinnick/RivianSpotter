// Title case for headings, titles, buttons, tabs, menu items and labels (not body sentences).
// Every word is capitalized except short joining words in the middle: articles, coordinating
// conjunctions and prepositions of three letters or fewer. Words that already carry a capital
// after their first letter, or a digit, are left alone: kW, kWh, iCloud, RivSpotter, R1S, 20–80%.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.TitleCase = api;
})(typeof self !== "undefined" ? self : this, function () {
  const SMALL = new Set(["a", "an", "the", "and", "but", "or", "nor", "for", "so", "yet", "as", "at", "by",
    "in", "of", "off", "on", "per", "to", "up", "via", "vs"]);
  // Units stay as written.
  const KEEP = new Set(["kw", "kwh", "mi", "km", "min", "mph", "hr", "hrs", "am", "pm"]);

  function word(w, edge) {
    if (!/^[a-z]/.test(w)) return w; // already capitalized, a number or a symbol
    if (/[A-Z0-9]/.test(w.slice(1))) return w; // iCloud, kWh
    const lower = w.toLowerCase();
    if (KEEP.has(lower)) return w;
    if (!edge && SMALL.has(lower)) return w;
    return w[0].toUpperCase() + w.slice(1);
  }

  function titleCase(text) {
    if (typeof text !== "string" || !text) return text;
    // Each " · " or ": " part is its own title, so its first and last words are capitalized too.
    return text.split(/(\s+·\s+|:\s+|\s+—\s+|\s+–\s+)/).map((part, index) => {
      if (index % 2) return part;
      const tokens = part.split(/(\s+|-|\/)/);
      const words = tokens.map((t, i) => (/^(\s+|-|\/)$/.test(t) || !t ? null : i)).filter((i) => i !== null);
      return tokens.map((t, i) => {
        if (/^(\s+|-|\/)$/.test(t) || !t) return t;
        const lead = t.match(/^[("“‘']*/)[0];
        const core = t.slice(lead.length);
        return lead + word(core, i === words[0] || i === words[words.length - 1]);
      }).join("");
    }).join("");
  }

  return { titleCase };
});
