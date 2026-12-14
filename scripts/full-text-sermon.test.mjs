import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const sermonPage = await readFile('dist/sermons/2026-12-13/index.html', 'utf8');
const fallbackPage = await readFile('dist/sermons/2026-12-06/index.html', 'utf8');

assert.match(sermonPage, /기독교는 성경을 기초로하는 종교입니다\./);
assert.match(sermonPage, /이스라엘 백성들은 신발 위에 등잔을 올려두었습니다\./);
assert.match(sermonPage, /우리가 걸어가는 인생의 길이 대낮처럼 환한 낮이면/);
assert.match(sermonPage, /주야로 말씀을 묵상하고\(시1:1\)/);
assert.match(sermonPage, /주의 말씀은 내 발에 등이요 내 길에 빛이니이다\./);
assert.match(sermonPage, /articleBody/);
assert.match(sermonPage, /pUrSiqpDDb8/);
assert.match(fallbackPage, /12월은 예수 그리스도의 탄생을 기뻐하고 기다리는 성탄의 계절입니다\./);

console.log('full-text-sermon: PASS (fullText detail, summary fallback, article body, memory verse, YouTube)');
