// Pull the drawn text out of a PDFKit file: inflate each content stream
// and decode the hex strings in its TJ operators, one line per operator.
function pdfText(buf) {
  const zlib = require("node:zlib");
  const raw = buf.toString("latin1");
  const lines = [];
  // PDFKit writes a single LF before endstream. A preceding CR belongs
  // to the compressed bytes. Dropping it can make a whole page look blank.
  const streamRe = /stream\r?\n([\s\S]*?)\nendstream/g;
  let m;
  while ((m = streamRe.exec(raw))) {
    let body;
    try { body = zlib.inflateSync(Buffer.from(m[1], "latin1")).toString("latin1"); } catch { continue; }
    for (const tj of body.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
      lines.push([...tj[1].matchAll(/<([0-9a-fA-F]*)>/g)]
        .map((h) => Buffer.from(h[1], "hex").toString("latin1")).join(""));
    }
  }
  return lines;
}

module.exports = { pdfText };
