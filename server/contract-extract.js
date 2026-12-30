import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { httpError, todayISO } from "./logic.js";
import { HBS } from "./fields.js";

const require = createRequire(import.meta.url);
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const LANG_PATH = path.join(ROOT, "ocr-data");
const FONT_DIR = path.join(ROOT, "..", "node_modules", "pdfjs-dist", "standard_fonts") + path.sep;
const MAX_PAGES = 12;
const MAX_OCR_EDGE = 2000;

const PDF_MAGIC = Buffer.from("%PDF");
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

let workerPromise;
let canvasModule;

function decodeName(file) {
  return String(file?.originalname || file?.filename || "upload").slice(0, 180);
}

function extOf(name) {
  return path.extname(String(name || "")).toLowerCase();
}

export function detectUploadKind(file) {
  const buffer = file?.buffer;
  if (!buffer?.length) return "";
  const name = decodeName(file).toLowerCase();
  const mime = String(file.mimetype || "").toLowerCase();
  if (buffer.subarray(0, 4).equals(PDF_MAGIC)) return "pdf";
  if (buffer.subarray(0, 3).equals(JPEG_MAGIC)) return "jpeg";
  if (buffer.subarray(0, 4).equals(PNG_MAGIC)) return "png";
  if (buffer.length > 12 && buffer.subarray(0, 4).toString() === "RIFF" && buffer.subarray(8, 12).toString() === "WEBP") return "webp";
  if (isHeic(buffer, mime, name)) return "heic";
  if (mime === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (mime === "image/jpeg" || /\.jpe?g$/.test(name)) return "jpeg";
  if (mime === "image/png" || name.endsWith(".png")) return "png";
  if (mime === "image/webp" || name.endsWith(".webp")) return "webp";
  return "";
}

function isHeic(buffer, mime, name) {
  if (mime === "image/heic" || mime === "image/heif" || name.endsWith(".heic") || name.endsWith(".heif")) return true;
  if (buffer.length < 12) return false;
  if (buffer.subarray(4, 8).toString() !== "ftyp") return false;
  const brand = buffer.subarray(8, 12).toString().toLowerCase();
  return ["heic", "heix", "heif", "mif1", "msf1", "hevc"].includes(brand);
}

async function loadCanvas() {
  if (canvasModule !== undefined) return canvasModule;
  try {
    canvasModule = await import("@napi-rs/canvas");
  } catch {
    canvasModule = null;
  }
  return canvasModule;
}

function rgbaToPng(width, height, data) {
  const png = new PNG({ width, height });
  png.data = Buffer.from(data);
  return PNG.sync.write(png);
}

function downscaleRgba(width, height, data, maxEdge = MAX_OCR_EDGE) {
  const edge = Math.max(width, height);
  if (edge <= maxEdge) return { width, height, data };
  const scale = maxEdge / edge;
  const nextW = Math.max(1, Math.round(width * scale));
  const nextH = Math.max(1, Math.round(height * scale));
  const next = Buffer.alloc(nextW * nextH * 4);
  for (let y = 0; y < nextH; y += 1) {
    const srcY = Math.min(height - 1, Math.floor(y / scale));
    for (let x = 0; x < nextW; x += 1) {
      const srcX = Math.min(width - 1, Math.floor(x / scale));
      const src = (srcY * width + srcX) * 4;
      const dst = (y * nextW + x) * 4;
      next[dst] = data[src];
      next[dst + 1] = data[src + 1];
      next[dst + 2] = data[src + 2];
      next[dst + 3] = data[src + 3];
    }
  }
  return { width: nextW, height: nextH, data: next };
}

async function decodeImage(buffer, kind) {
  if (kind === "jpeg") {
    try {
      const decoded = jpeg.decode(buffer, { maxMemoryUsageInMB: 256 });
      return { width: decoded.width, height: decoded.height, data: decoded.data };
    } catch {
      throw httpError(400, "That photo could not be read. Try a JPG, PNG, WEBP, or HEIC image.");
    }
  }
  if (kind === "png") {
    const decoded = PNG.sync.read(buffer);
    return { width: decoded.width, height: decoded.height, data: decoded.data };
  }
  if (kind === "webp") {
    const { decode } = await import("@jsquash/webp");
    const decoded = await decode(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
    return { width: decoded.width, height: decoded.height, data: Buffer.from(decoded.data) };
  }
  if (kind === "heic") {
    const decode = require("heic-decode");
    const decoded = await decode({ buffer });
    return { width: decoded.width, height: decoded.height, data: Buffer.from(decoded.data) };
  }
  throw httpError(400, "Upload a PDF or a photo of the signed Purchase Agreement.");
}

function jpegFromRgba(image) {
  const scaled = downscaleRgba(image.width, image.height, image.data, 2400);
  const encoded = jpeg.encode({ data: scaled.data, width: scaled.width, height: scaled.height }, 86);
  return { buffer: encoded.data, width: scaled.width, height: scaled.height };
}

export function imagesToPdf(pages) {
  if (!pages.length) throw httpError(400, "Upload at least one contract page.");
  const objects = [];
  const kids = [];
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push(""); // pages filled later
  pages.forEach((page, index) => {
    const imageId = 3 + index * 3;
    const contentId = imageId + 1;
    const pageId = imageId + 2;
    kids.push(`${pageId} 0 R`);
    const width = page.width;
    const height = page.height;
    const pageW = 612;
    const pageH = Math.max(792, Math.round((height / width) * pageW));
    objects.push(Buffer.concat([
      Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.buffer.length} >>\nstream\n`),
      page.buffer,
      Buffer.from("\nendstream"),
    ]));
    const content = `q ${pageW} 0 0 ${pageH} 0 0 cm /Im${index} Do Q`;
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Contents ${contentId} 0 R /Resources << /XObject << /Im${index} ${imageId} 0 R >> >> >>`);
  });
  objects[1] = `<< /Type /Pages /Count ${pages.length} /Kids [${kids.join(" ")}] >>`;

  const chunks = [Buffer.from("%PDF-1.4\n")];
  const offsets = [0];
  let position = chunks[0].length;
  objects.forEach((object, index) => {
    offsets.push(position);
    const header = Buffer.from(`${index + 1} 0 obj\n`);
    const body = Buffer.isBuffer(object) ? object : Buffer.from(String(object));
    const footer = Buffer.from("\nendobj\n");
    chunks.push(header, body, footer);
    position += header.length + body.length + footer.length;
  });
  const xref = position;
  let table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    table += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  table += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  chunks.push(Buffer.from(table));
  return Buffer.concat(chunks);
}

async function pdfDocument(buffer) {
  const loading = getDocument({
    data: new Uint8Array(buffer),
    disableWorker: true,
    isEvalSupported: false,
    useSystemFonts: true,
    standardFontDataUrl: FONT_DIR,
  });
  const doc = await loading.promise;
  return { doc, loading };
}

export async function extractPdfText(buffer) {
  const { doc, loading } = await pdfDocument(buffer);
  const pages = Math.min(doc.numPages, MAX_PAGES);
  const lines = [];
  for (let i = 1; i <= pages; i += 1) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const text = content.items.map((item) => item.str).join(" ").replace(/\s+/g, " ").trim();
    if (text) lines.push(text);
  }
  await doc.cleanup();
  await loading.destroy();
  return lines.join("\n");
}

async function renderPdfPages(buffer) {
  const canvas = await loadCanvas();
  if (!canvas?.createCanvas) return [];
  const { doc, loading } = await pdfDocument(buffer);
  const pages = [];
  const count = Math.min(doc.numPages, MAX_PAGES);
  for (let i = 1; i <= count; i += 1) {
    const page = await doc.getPage(i);
    const viewport = page.getViewport({ scale: 2 });
    const surface = canvas.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvasContext: surface.getContext("2d"), viewport }).promise;
    pages.push(surface.toBuffer("image/png"));
  }
  await doc.cleanup();
  await loading.destroy();
  return pages;
}

async function ocrWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = await import("tesseract.js");
      if (!fs.existsSync(path.join(LANG_PATH, "eng.traineddata.gz"))) {
        throw new Error("OCR language data is missing.");
      }
      return createWorker("eng", 1, {
        langPath: LANG_PATH,
        gzip: true,
        cacheMethod: "none",
        logger: () => {},
      });
    })().catch((error) => {
      workerPromise = undefined;
      throw error;
    });
  }
  return workerPromise;
}

export async function stopOcrWorker() {
  if (!workerPromise) return;
  const worker = await workerPromise.catch(() => null);
  workerPromise = undefined;
  await worker?.terminate?.();
}

export async function ocrImage(buffer) {
  const worker = await ocrWorker();
  const result = await worker.recognize(buffer);
  return {
    text: String(result?.data?.text || ""),
    confidence: Number(result?.data?.confidence || 0),
  };
}

function usefulText(text) {
  return String(text || "").replace(/[^A-Za-z0-9]/g, "").length >= 40;
}

function cleanLine(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function firstMatch(text, patterns) {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return cleanLine(match[1]);
  }
  return "";
}

function moneyValue(value) {
  const text = String(value || "").replace(/[^0-9.]/g, "");
  if (!text) return "";
  const number = Number(text);
  return Number.isFinite(number) ? String(Math.round(number)) : "";
}

function daysValue(value) {
  const match = String(value || "").match(/(\d{1,3})/);
  return match ? match[1] : "";
}

function isoFromParsed(value) {
  const text = cleanLine(value);
  if (!text) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const slash = text.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
  if (slash) {
    const year = slash[3].length === 2 ? `20${slash[3]}` : slash[3];
    return `${year}-${slash[1].padStart(2, "0")}-${slash[2].padStart(2, "0")}`;
  }
  const named = Date.parse(text);
  if (!Number.isNaN(named)) return new Date(named).toISOString().slice(0, 10);
  return "";
}

function matchRep(value, roster) {
  const text = cleanLine(value).toLowerCase();
  if (!text) return "";
  const names = roster?.length ? roster : HBS;
  return names.find((name) => text === name.toLowerCase() || text.includes(name.toLowerCase())) || "";
}

export function parsePurchaseAgreement(rawText, roster = HBS) {
  const text = String(rawText || "").replace(/\u00a0/g, " ");
  const flat = text.replace(/[ \t]+/g, " ");
  const address = firstMatch(flat, [
    /property\s*address\s*[:\-]\s*([^\n]+?)(?=\s+(?:seller|buyer|purchase|earnest|closing|due|authorized|signed)|$)/i,
    /(?:subject\s+)?property\s*[:\-]\s*([^\n]+?)(?=\s+(?:seller|buyer|purchase)|$)/i,
    /premises\s*[:\-]\s*([^\n]+)/i,
  ]);
  const seller = firstMatch(flat, [
    /seller(?:\s*name)?s?\s*[:\-]\s*([^\n]+?)(?=\s+(?:seller\s*email|buyer|purchase|property|email)|$)/i,
    /between\s+([A-Z][A-Za-z .,'-]{2,80})\s+\(?["']?seller/i,
  ]);
  const sellerEmail = firstMatch(flat, [
    /seller(?:'s)?\s*e-?mails?\s*[:\-]\s*([A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}(?:\s*[,;]\s*[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,})*)/i,
    /e-?mails?\s*[:\-]\s*([A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,})/i,
  ]);
  const purchasePrice = moneyValue(firstMatch(flat, [
    /purchase\s*price\s*[:\-]?\s*\$?\s*([0-9][0-9,]*(?:\.\d{2})?)/i,
    /(?:sale|contract)\s*price\s*[:\-]?\s*\$?\s*([0-9][0-9,]*(?:\.\d{2})?)/i,
  ]));
  const earnestMoney = moneyValue(firstMatch(flat, [
    /earnest\s*money(?:\s*deposit)?\s*[:\-]?\s*\$?\s*([0-9][0-9,]*(?:\.\d{2})?)/i,
    /\bemd\b\s*[:\-]?\s*\$?\s*([0-9][0-9,]*(?:\.\d{2})?)/i,
  ]));
  const closingTimeline = daysValue(firstMatch(flat, [
    /closing(?:\s*timeline|\s*period)?\s*[:\-]?\s*([0-9]{1,3}\s*(?:days?)?)/i,
    /close(?:\s+of\s+escrow)?\s+(?:within|in)\s+([0-9]{1,3})\s*days/i,
  ]));
  const dueDiligence = daysValue(firstMatch(flat, [
    /due\s*diligence(?:\s*period)?\s*[:\-]?\s*([0-9]{1,3}\s*(?:days?)?)/i,
    /inspection\s*period\s*[:\-]?\s*([0-9]{1,3}\s*(?:days?)?)/i,
  ]));
  const signer = firstMatch(flat, [
    /authorized\s*signer\s*[:\-]\s*([^\n]+?)(?=\s+(?:signed|seller|buyer|date)|$)/i,
    /acquisitions?\s*rep(?:resentative)?\s*[:\-]\s*([^\n]+?)(?=\s+(?:signed|seller|buyer)|$)/i,
    /(?:buyer'?s)?\s*agent\s*[:\-]\s*([^\n]+)/i,
  ]);
  const signedDate = isoFromParsed(firstMatch(flat, [
    /signed\s*date\s*[:\-]\s*([0-9]{1,4}[\/\-.][0-9]{1,2}[\/\-.][0-9]{1,4}|[A-Za-z]+\s+\d{1,2},?\s+\d{4}|\d{4}-\d{2}-\d{2})/i,
    /(?:effective|contract)\s*date\s*[:\-]\s*([0-9]{1,4}[\/\-.][0-9]{1,2}[\/\-.][0-9]{1,4}|\d{4}-\d{2}-\d{2})/i,
  ]));
  const contractType = /novation/i.test(flat) ? "Novation" : "Purchase Agreement";
  const fields = {
    propertyAddress: address.replace(/[.;]+$/, ""),
    sellerName: seller.replace(/[.;]+$/, ""),
    sellerEmail,
    purchasePrice,
    earnestMoney,
    closingTimeline,
    dueDiligence,
    authorizedSigner: matchRep(signer, roster) || signer,
    signedDate: signedDate || todayISO(),
    contractType,
    photosLink: "",
  };
  const missing = [];
  if (!fields.propertyAddress) missing.push("Property Address");
  if (!fields.sellerName) missing.push("Seller Name(s)");
  if (!fields.purchasePrice) missing.push("Purchase Price");
  return { fields, missing, parsedSigner: fields.authorizedSigner };
}

async function ocrBuffers(buffers) {
  const parts = [];
  let confidenceTotal = 0;
  let counted = 0;
  for (const buffer of buffers.slice(0, MAX_PAGES)) {
    try {
      const result = await ocrImage(buffer);
      if (result.text.trim()) parts.push(result.text);
      confidenceTotal += result.confidence;
      counted += 1;
    } catch (error) {
      console.error("Contract OCR failed", error);
    }
  }
  return {
    text: parts.join("\n"),
    confidence: counted ? confidenceTotal / counted : 0,
  };
}

export async function prepareContractUpload(files) {
  const list = Array.isArray(files) ? files.filter((file) => file?.buffer?.length) : [];
  if (!list.length) throw httpError(400, "Drop or choose a signed Purchase Agreement.");
  if (list.length > MAX_PAGES) throw httpError(400, "Upload 12 pages or fewer.");
  const kinds = list.map((file) => detectUploadKind(file));
  if (kinds.some((kind) => !kind)) {
    throw httpError(400, "Upload a PDF, JPG, PNG, WEBP, or HEIC Purchase Agreement.");
  }
  const pdfCount = kinds.filter((kind) => kind === "pdf").length;
  if (pdfCount && list.length > 1) {
    throw httpError(400, "Upload one PDF, or multiple photos of the contract pages.");
  }
  if (pdfCount === 1) {
    const pdf = list[0].buffer;
    if (pdf.length > 8 * 1024 * 1024) throw httpError(413, "The contract file must be 8 MB or smaller.");
    return { pdf, sourceKind: "pdf", originalName: decodeName(list[0]) };
  }
  const pages = [];
  for (let i = 0; i < list.length; i += 1) {
    const image = await decodeImage(list[i].buffer, kinds[i]);
    pages.push(jpegFromRgba(image));
  }
  const pdf = imagesToPdf(pages);
  if (pdf.length > 8 * 1024 * 1024) throw httpError(413, "The contract file must be 8 MB or smaller.");
  return { pdf, sourceKind: "photos", originalName: decodeName(list[0]), photoPages: pages.length };
}

export async function extractContractFields(pdf, roster) {
  let text = "";
  let method = "text";
  let confidence = 100;
  try {
    text = await extractPdfText(pdf);
  } catch (error) {
    console.error("PDF text extraction failed", error);
  }
  if (!usefulText(text)) {
    method = "ocr";
    const rendered = await renderPdfPages(pdf).catch((error) => {
      console.error("PDF page render failed", error);
      return [];
    });
    const ocr = await ocrBuffers(rendered);
    text = ocr.text;
    confidence = ocr.confidence;
  }
  const parsed = parsePurchaseAgreement(text, roster);
  const incomplete = parsed.missing.length > 0 || (method === "ocr" && confidence < 70);
  return {
    ...parsed,
    text,
    method,
    confidence,
    incomplete,
    warning: incomplete
      ? "Some fields could not be read cleanly. Review and complete any blank field before saving."
      : "",
  };
}
