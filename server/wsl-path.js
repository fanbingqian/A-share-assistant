'use strict';
/** 把 Windows 路径换算成 WSL 路径；在 WSL/Linux 下原样返回。 */
const path = require('node:path');

function toWslPath(p) {
  const abs = path.resolve(String(p || '.')).replace(/\\/g, '/');
  const m = /^([A-Za-z]):\/(.*)$/.exec(abs);
  return m ? '/mnt/' + m[1].toLowerCase() + '/' + m[2] : abs;
}

/** 当前项目根目录在 WSL 里的路径（打包后 = resources/app） */
const PROJECT_ROOT = path.resolve(__dirname, '..');
const PROJECT_WSL = toWslPath(PROJECT_ROOT);

module.exports = { toWslPath, PROJECT_WSL };
