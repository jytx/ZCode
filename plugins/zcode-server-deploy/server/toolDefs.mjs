// 工具 schema 定义（tools/list 的返回内容）与参数读取辅助。
//
// 与 tools.mjs 的编排逻辑分文件：schema 是静态声明，编排是执行路径，
// 两边变更频率不同；tools.mjs 因此保持在行数门禁内。

/**
 * 工具描述（输入 schema 用 JSON Schema 子集，宿主与页面都能读懂）。
 * @typedef {{ name: string, description: string,
 *   inputSchema: { type: "object", properties: Record<string, unknown>, required?: string[] } }} ToolDef
 */

/** @type {ToolDef[]} */
export const TOOL_DEFS = [
  {
    name: "get_deploy_defaults",
    description: "读取部署表单默认值：当前 ZCode 版本号、默认 Node 版本、可选的已存 SSH 连接、默认代理地址、sshpass 可用性。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "start_deploy",
    description: "启动 ZCode server 部署到指定服务器（同一时刻仅允许一个任务）。",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "object",
          description: "部署目标：saved 用已存连接档案，manual 手动指定",
          properties: {
            mode: { type: "string", enum: ["saved", "manual"] },
            profileId: { type: "string", description: "mode=saved 时的连接档案 id" },
            host: { type: "string", description: "mode=manual 时的服务器 IP 或域名" },
            port: { type: "number", description: "mode=manual 时的 SSH 端口，默认 22" },
            username: { type: "string", description: "mode=manual 时的 SSH 用户，默认 root" },
            privateKeyPath: { type: "string", description: "可选私钥路径（两种模式都可带）" },
            password: { type: "string", description: "mode=manual 时的 SSH 密码，仅内存传递不缓存，需要 sshpass" },
          },
          required: ["mode"],
        },
        version: { type: "string", description: "ZCode 版本号，需与桌面端一致" },
        nodeVersion: { type: "string", description: "glibc-217 Node 版本，默认 22.16.0；须与 server 包内置版本一致" },
        useProxy: { type: "boolean", description: "是否使用代理下载" },
        proxyUrl: { type: "string", description: "代理地址，useProxy=true 时必填" },
      },
      required: ["target", "version", "useProxy"],
    },
  },
  {
    name: "get_deploy_status",
    description: "查询部署状态、增量日志与当前进度帧（按 sinceSeq 之后的更新）。",
    inputSchema: {
      type: "object",
      properties: {
        sinceSeq: { type: "number", description: "已收到的最大 seq，默认 0 返回全部" },
      },
    },
  },
  {
    name: "cancel_deploy",
    description: "取消进行中的部署任务（杀本地进程组；远程已开始的步骤不中断）。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "open_cache_dir",
    description: "打开本地下载缓存目录（server 包与 node 包所在，可按版本保留复用）。",
    inputSchema: {
      type: "object",
      properties: {
        version: { type: "string", description: "ZCode 版本号，打开 ~/.zcode-deploy-cache/<版本>/" },
      },
      required: ["version"],
    },
  },
];

/**
 * 参数读取辅助：取字符串参数，非字符串返回 null。
 * @param {Record<string, unknown>} params 工具参数
 * @param {string} key 键名
 * @returns {string | null} 字符串值或 null
 */
export function readString(params, key) {
  const value = params[key];
  return typeof value === "string" ? value : null;
}

/**
 * 参数读取辅助：取布尔参数，缺省 false。
 * @param {Record<string, unknown>} params 工具参数
 * @param {string} key 键名
 * @returns {boolean} 布尔值
 */
export function readBoolean(params, key) {
  return params[key] === true;
}

/**
 * 参数读取辅助：取正整数端口，非法返回 null。
 * @param {Record<string, unknown>} params 工具参数
 * @param {string} key 键名
 * @returns {number | null} 端口或 null
 */
export function readPort(params, key) {
  const value = params[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65535) return null;
  return value;
}
