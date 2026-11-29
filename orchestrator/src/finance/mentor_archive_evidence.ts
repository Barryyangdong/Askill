import { z } from "zod";
import { readJson } from "../fsutil.ts";
import type { MentorPack } from "./mentors.ts";

// The app builds these paths from the published archive. The browser may decode
// percent-escaped Chinese, but must never reinterpret a segment as another path.
export const archivePath = z.string().max(1024).refine(value => {
  const [pathname,anchor,...extra]=value.split("#");
  if (!pathname || extra.length || (anchor!==undefined && !/^r\d+$/.test(anchor))) return false;
  const parts=pathname.split("/");
  if (parts.length!==6 || parts[0]!=="" || parts[1]!=="mentor-archives" || !/^[a-zA-Z0-9_-]+$/.test(parts[2]!)) return false;
  try {
    const [author,tid,page]=parts.slice(3).map(decodeURIComponent);
    return !!author && /^[\p{L}\p{N}_-]+$/u.test(author) && /^[a-zA-Z0-9]+$/.test(tid!) &&
      /^(阅读|回复\d+)\.html$/.test(page!);
  } catch { return false; }
});

const webUrl=z.url({protocol:/^https?$/});
const stamp=z.string().regex(/^\d{4}-\d\d-\d\d(?: (?:[01]\d|2[0-3]):[0-5]\d)?$/).refine(s=>z.iso.date().safeParse(s.slice(0,10)).success);
export const archiveRecordSchema=z.object({
  kind:z.enum(["image","dialogue","record"]),origin:z.literal("secondary").default("secondary"),
  date:stamp,source:z.string().trim().min(1),text:z.string().trim().min(1),url:webUrl,
  archivePath:archivePath.optional(),imageUrl:webUrl.optional(),
});
export const dialogueSchema=z.object({
  date:stamp,questionAuthor:z.string().trim().min(1),answerAuthor:z.string().trim().min(1),
  question:z.string(),answer:z.string(),url:webUrl,archivePath:archivePath.optional(),
  questionReplyId:z.string().optional(),answerReplyId:z.string().optional(),
});
const sources=new WeakMap<MentorPack,{fingerprint:string; evidence?:string}>();
export function registerArchive(pack:MentorPack, fingerprint:string, evidence?:string) {
  sources.set(pack,{fingerprint,evidence});
}
export function archiveFingerprint(pack:MentorPack) { return sources.get(pack)?.fingerprint; }
export function shareArchive(source:MentorPack, copy:MentorPack) {
  const archive=sources.get(source);
  if (archive) sources.set(copy,archive);
}
export function archiveRecords(pack:MentorPack) {
  const file=sources.get(pack)?.evidence;
  return [
    ...(file ? archiveRecordSchema.array().parse(readJson(file)) : []),
    ...(pack.records ?? []),
    ...(pack.dialogues ?? []).map(d=>({
      kind:"dialogue" as const,origin:"secondary" as const,date:d.date,source:d.answerAuthor+"回复"+d.questionAuthor,
      text:d.questionAuthor+"："+d.question+"\n"+d.answerAuthor+"："+d.answer,url:d.url,archivePath:d.archivePath,
    })),
  ];
}
