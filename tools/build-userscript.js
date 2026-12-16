// 모바일용 유저스크립트를 한 파일로 묶습니다.
//
//   node tools/build-userscript.js
//
// neighbor-helper-mobile/src/main.js 안의 자리표시에
// PC 확장 프로그램과 함께 쓰는 neighbor-helper/lib.js 를 그대로 끼워 넣습니다.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'neighbor-helper-mobile/neighbor-helper.user.js');

function build() {
  const lib = fs.readFileSync(path.join(ROOT, 'neighbor-helper/lib.js'), 'utf8');
  const src = fs.readFileSync(path.join(ROOT, 'neighbor-helper-mobile/src/main.js'), 'utf8');
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'neighbor-helper/manifest.json'), 'utf8'));
  const SLOT = '/*__LIB__*/';
  if (src.split(SLOT).length !== 2) throw new Error('main.js 에 ' + SLOT + ' 자리가 정확히 한 번 있어야 합니다.');
  const indented = lib
    .trim()
    .split('\n')
    .map((line) => (line ? '  ' + line : line))
    .join('\n')
    .trim();
  return src.replace(SLOT, () => indented).replace(/__VERSION__/g, () => version);
}

if (require.main === module) {
  fs.writeFileSync(OUT, build());
  console.log('만들었어요: ' + path.relative(ROOT, OUT));
}

module.exports = { build, OUT };
