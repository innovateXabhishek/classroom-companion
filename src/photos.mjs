import sharp from 'sharp';
import { check, Problem } from './errors.mjs';

export const MAX_FILE = 5*1024*1024;

function photoAdvisory(meta, samples, info) {
  let total = 0;
  let edgeEnergy = 0;
  let interior = 0;
  for (let y=1;y<info.height-1;y++) {
    for (let x=1;x<info.width-1;x++) {
      const i = y*info.width+x;
      const value = samples[i];
      total += value;
      const laplacian = 4*value-samples[i-1]-samples[i+1]-samples[i-info.width]-samples[i+info.width];
      edgeEnergy += laplacian ** 2;
      interior++;
    }
  }
  if (Math.min(meta.width,meta.height)<480) return 'Small photo. Written work may be hard to read.';
  if (interior && total/interior<65) return 'Dark photo. Try brighter, even light.';
  if (interior && edgeEnergy/interior<35) return 'Low detail. Check focus and make sure the writing fills the frame.';
  return null;
}

export async function buildAttachment(bytes, originalName = 'submission') {
  check(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= MAX_FILE,400,'Files must be 5 MB or smaller.');
  const name = String(originalName).replace(/[^\p{L}\p{N} ._()-]/gu,'_').trim().slice(0,100) || 'submission';
  if (bytes.subarray(0,5).toString() === '%PDF-') return {kind:'file',name,mime:'application/pdf',bytes};
  try {
    const image = sharp(bytes,{limitInputPixels:25_000_000,animated:false,failOn:'error'});
    const meta = await image.metadata();
    check(['jpeg','png','webp'].includes(meta.format) && (meta.pages ?? 1) === 1,400,'Use a JPEG, PNG, WebP image or PDF.');
    const {data,info} = await image.clone().autoOrient().flatten({background:'#fff'}).resize(320,320,{
      fit:'inside',withoutEnlargement:true
    }).greyscale().raw().toBuffer({resolveWithObject:true});
    const preview = await image.autoOrient().flatten({background:'#fff'}).resize(840,840,{
      fit:'inside',withoutEnlargement:true
    }).jpeg({quality:82}).toBuffer();
    return {kind:'photo',name,mime:`image/${meta.format}`,bytes,preview,note:photoAdvisory(meta,data,info)};
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem(400,'Could not read that file. Try a valid JPEG, PNG, WebP or PDF.');
  }
}
