'use strict';
const {protect} = require('./shy-api.cjs');
async function main(argv) {
  if (argv.length !== 1 || !['super-import', 'mobile-import'].includes(argv[0])) throw Error('credentials super-import|mobile-import；仅从标准输入读取 JSON。');
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  let value;
  try {value = JSON.parse(input.replace(/^\uFEFF/, ''));}
  catch {throw Error('凭证输入不是有效 JSON；不输出输入内容。');}
  if (argv[0] === 'super-import') require('./super-session.cjs').sharedStore(protect).save(value);
  else require('./mobile-store.cjs').sharedMobileStore(protect).save(value.mobile);
  console.log('已加密保存共享凭证；未发送短信或写入申报。');
}
module.exports = {main};
