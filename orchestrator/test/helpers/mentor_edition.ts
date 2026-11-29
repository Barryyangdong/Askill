import fs from "node:fs";
import test from "node:test";
import type {MentorPack} from "../../src/finance/mentors.ts";
import {registerPlaybookCandidates, type PlaybookRule} from "../../src/finance/mentor_playbook.ts";

const marker = JSON.parse(fs.readFileSync(new URL("../../../knowledge/mentors/tuixue.json", import.meta.url), "utf8"));
export const publicMethodsEdition = marker.version.startsWith("public-methods-");
export const archiveReplay = publicMethodsEdition ? test.skip : test;

// A self-contained method for tests of the prompt, renderer and cache, independent of forum material.
export const sampleThemeRule: PlaybookRule = {
  id:"theme-continuity", title:"观察题材内的接力", question:"题材内前排得到持续跟随了吗？",
  logic:"把前排和同题材后续反应放在一起比较。", purpose:"theme", limits:"需要连续交易日的同组样本。",
  window:{label:"连续三个交易日",sessions:3}, status:"tested", checks:[],
  reading:{question:"题材内前排得到持续跟随了吗？",basis:"firsthand",dimensions:["themes","leaders","emotion"]},
  sources:[
    {url:"https://example.org/sample/early",date:"2016-01-04",title:"样例观察一",role:"principle",text:"样例提问先观察同组能否跟随。"},
    {url:"https://example.org/sample/later",date:"2016-01-08",title:"样例观察二",role:"action",text:"模拟复盘再比较前排与跟随反馈。"},
  ],
};

export function sampleFirsthandPack(): MentorPack {
  const pack: MentorPack = {id:"test-theme-method",name:"测试选手",version:"1",summary:"",
    quotes:sampleThemeRule.sources.map(s=>({date:s.date, url:s.url, text:s.text, source:s.title})),methods:[],cases:[]};
  registerPlaybookCandidates(pack,[sampleThemeRule]);
  return pack;
}
