/**
 * 人物(资料包)接口的共享契约:GET /mentors、POST /mentors {name}、POST /mentors/import-pack。
 * 人物包本身的 schema 在 mentor_materials.ts 等处(GET /mentors/pack-schema 由 z.toJSONSchema 生成),这里只放列表与卡片。
 * 只许 import zod 与同目录文件(前端 tsc 也会检查这里)。
 */
import { z } from "zod";

/** 人物卡片:列表元素,也是新建 / 导入的响应 */
export const MentorCard = z.object({
  id: z.string(),
  name: z.string(),
  summary: z.string(),
  version: z.string(),
  caseCount: z.number(),
  quoteCount: z.number(),
  displayOrder: z.number().optional(),
  /** 有人格档案,盘面研判默认看手记 */
  persona: z.literal(true).optional(),
});
export type MentorCard = z.infer<typeof MentorCard>;

export const MentorList = z.object({ mentors: z.array(MentorCard) });
export type MentorList = z.infer<typeof MentorList>;

/** POST /mentors:按名字建一个空档案(同名已存在就回那一个);名字 ≤36 字、不含控制字符和尖括号 */
export const MentorCreateRequest = z.object({ name: z.string() });
export type MentorCreateRequest = z.infer<typeof MentorCreateRequest>;
