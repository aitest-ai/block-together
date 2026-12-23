// 把官方 Scratch 編輯器（npm 套件）和自己的網頁組成 public/
import {cpSync, rmSync, mkdirSync, existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
const nm = 'node_modules', out = 'public';
rmSync(out, {recursive: true, force: true});
mkdirSync(out);
const gui = join(nm, '@scratch/scratch-gui/dist');
cpSync(gui, out, { // 編輯器內部以網站根目錄找檔案
    recursive: true,
    filter: s => !/\.map$|\/types(\/|$)|\/libraries(\/|$)|\/scratch-gui\.js/.test(s)
});
cpSync('web', out, {recursive: true});
cpSync('shared', join(out, 'shared'), {recursive: true});
cpSync(join(nm, '@fontsource/huninn/files'), join(out, 'font/files'), {recursive: true, filter: s => !/\.woff$/.test(s)});
const css = ['index.css', '400.css'].map(f => join(nm, '@fontsource/huninn', f)).find(existsSync);
writeFileSync(join(out, 'font/huninn.css'), readFileSync(css, 'utf8').replace(/,\s*url\([^)]*\.woff\)\s*format\(['"]woff['"]\)/g, ''));
cpSync(join(nm, 'qrcode-generator/qrcode.js'), join(out, 'qrcode.js'), {});
console.log('public/ 完成');
