// 把一份普通 JSON Schema 改写成 OpenAI 严格结构化输出（strict: true）收得下的写法，并把回答还原回原来的形状。
// `codex exec --output-schema` 一律按严格模式提交：每个对象的字段都得列为必填、不许多出字段、
// 不认的关键字整份拒收，这一轮直接失败。产品的 schema 只是给模型的约束，回答照样由调用方自己校验，
// 所以这里删掉严格模式不认的约束（长度、默认值……）只降低命中率，不放松校验。

/** 严格模式认的关键字；其余（minLength、maxLength、default、$schema……）一律去掉 */
const KEPT = new Set([
  "type", "properties", "required", "additionalProperties", "items", "enum", "const", "anyOf",
  "description", "title", "$defs", "$ref", "pattern", "format",
  "minItems", "maxItems", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
]);

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

class Unconvertible extends Error {}

function nullable(schema: Json): Json {
  const t = schema.type;
  if (typeof t === "string") return t === "null" ? schema : { ...schema, type: [t, "null"], ...(Array.isArray(schema.enum) ? { enum: [...schema.enum, null] } : {}) };
  if (Array.isArray(t)) return t.includes("null") ? schema : { ...schema, type: [...t, "null"], ...(Array.isArray(schema.enum) ? { enum: [...schema.enum, null] } : {}) };
  return { anyOf: [schema, { type: "null" }] };
}

function convert(schema: unknown): Json {
  if (schema === true || (isObj(schema) && Object.keys(schema).length === 0)) throw new Unconvertible("任意值");
  if (!isObj(schema)) throw new Unconvertible("不是对象");
  if (schema.allOf || schema.oneOf || schema.not || schema.if) throw new Unconvertible("组合关键字");
  const out: Json = {};
  for (const [k, v] of Object.entries(schema)) if (KEPT.has(k)) out[k] = v;
  if (Array.isArray(out.anyOf)) out.anyOf = out.anyOf.map(convert);
  if (isObj(out.$defs)) out.$defs = Object.fromEntries(Object.entries(out.$defs).map(([k, v]) => [k, convert(v)]));
  if (out.items !== undefined) {
    if (Array.isArray(out.items)) throw new Unconvertible("元组");
    out.items = convert(out.items);
  }
  const isObject = out.type === "object" || (Array.isArray(out.type) && out.type.includes("object")) || isObj(out.properties);
  if (isObject) {
    // 键名不固定的对象（记录表）在严格模式里写不出来
    if (out.additionalProperties !== undefined && out.additionalProperties !== false) throw new Unconvertible("键名不固定");
    const props = isObj(out.properties) ? out.properties : {};
    if (!Object.keys(props).length) throw new Unconvertible("没有字段");
    const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
    out.properties = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, required.has(k) ? convert(v) : nullable(convert(v))]));
    out.required = Object.keys(props);
    out.additionalProperties = false;
  }
  return out;
}

/** 改写成严格模式收得下的 schema；写不出来（键名不固定、组合关键字……）时返回 null，调用方改用提示词说明格式 */
export function toStrictSchema(schema: unknown): Json | null {
  try { return convert(schema); } catch (e) { if (e instanceof Unconvertible) return null; throw e; }
}

function resolveRef(root: Json, schema: Json): Json {
  const ref = schema.$ref;
  if (typeof ref !== "string" || !ref.startsWith("#/$defs/")) return schema;
  const def = isObj(root.$defs) ? root.$defs[ref.slice("#/$defs/".length)] : undefined;
  return isObj(def) ? def : schema;
}

function restore(value: unknown, schema: unknown, root: Json): unknown {
  if (!isObj(schema)) return value;
  const s = resolveRef(root, schema);
  if (Array.isArray(value)) return isObj(s.items) ? value.map(v => restore(v, s.items, root)) : value;
  if (!isObj(value)) return value;
  if (Array.isArray(s.anyOf)) {
    // 原 schema 里 anyOf 的哪一支对得上说不准；只还原明显是对象的那一支
    const branch = s.anyOf.find(b => isObj(b) && isObj(resolveRef(root, b).properties));
    return branch ? restore(value, branch, root) : value;
  }
  if (!isObj(s.properties)) return value;
  const required = new Set(Array.isArray(s.required) ? s.required.map(String) : []);
  const out: Json = {};
  for (const [k, v] of Object.entries(value)) {
    // 原来可以不写的字段，严格模式逼着模型写了 null：去掉，等于没写
    if (v === null && k in s.properties && !required.has(k)) continue;
    out[k] = k in s.properties ? restore(v, s.properties[k], root) : v;
  }
  return out;
}

/** 按原 schema 把严格模式下多写出来的 null 去掉；不是 JSON 就原样返回，交给调用方报格式错 */
export function restoreFromStrict(reply: string, original: unknown): string {
  let parsed: unknown;
  try { parsed = JSON.parse(reply); } catch { return reply; }
  return JSON.stringify(restore(parsed, original, isObj(original) ? original : {}));
}
