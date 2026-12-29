// 数学记号排版单测：上下标、分数、根号、积分、分段函数、中文指数和 HTML 保留
import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMathText, formatMathHtml } from '../assets/js/mathfmt.js';

test('指数、下标与函数记号渲染为上下标', () => {
  const out = formatMathText('f_Y(y)={(1/2)e^{-y/2}, y>0; 0, 其他}');
  assert.ok(out.includes('f<sub>Y</sub>(y)'));
  assert.ok(out.includes('e<sup>−y/2</sup>'));
  assert.ok(!out.includes('^{-y/2}'));
  assert.ok(out.includes('math-cases'), '带分号的分段函数应渲染为 cases');
  assert.ok(out.includes('math-frac'), '(1/2) 应渲染为分数');

  const out2 = formatMathText('F\'_X(x)=f_X(x)，C_n^k p^k(1-p)^{n-k}');
  assert.ok(out2.includes('<sub>X</sub>'));
  assert.ok(out2.includes('<sub>n</sub><sup>k</sup>'));
  assert.ok(out2.includes('1-p)<sup>n−k</sup>'));
});

test('分段函数支持无花括号写法和多行极限', () => {
  const a = formatMathText('f(x) = 3e^(-3x)，x≥0；0，x<0，则E(X)=');
  assert.ok(a.includes('math-cases'));
  assert.ok(a.includes('3e<sup>−3x</sup>'));
  assert.ok(a.includes('</span></span>，则E(X)='), '“则E(X)=”应留在 cases 外');

  const b = formatMathText('F(x)={ 0，x<0；1/2，0≤x<1；1，x≥3 }');
  assert.ok(b.includes('math-cases'));
  assert.equal((b.match(/math-case"/g) || []).length, 3);
});

test('普通等式和中文句子不会被误判为分段函数', () => {
  const a = formatMathText('P(X=3)=C_10^3/10=1/10，P(X=4)=C_10^3/10=3/10；P(X=5)=C_10^3/10=3/5');
  assert.ok(!a.includes('math-cases'), '普通概率计算不应变成分段函数');
  const b = formatMathText('对固定y有F(-∞,y)=0，对固定x有F(x,-∞)=0；只有A正确');
  assert.ok(!b.includes('math-cases'), '文字解析不应变成分段函数');
});

test('分数、根号、积分上下限与符号', () => {
  const out = formatMathText('A. f(x)=1/√(2π)·e^(-x²/2)');
  assert.ok(out.includes('math-frac'));
  assert.ok(out.includes('math-sqrt'));
  assert.ok(out.includes('e<sup>−x²/2</sup>'));

  const integ = formatMathText('∫_{-∞}^{+∞} g(x)f(x)dx + ∫(-∞,+∞) f(x)dx + ∫0^{1/2}3x²dx');
  assert.equal((integ.match(/math-int-limits/g) || []).length, 3);
  assert.ok(integ.includes('<sup>+∞</sup><sub>−∞</sub>'));
  assert.ok(integ.includes('<sup>1/2</sup><sub>0</sub>'));

  const uni = formatMathText('∫₀^{+∞}4e^(-2(x+y))dy=2e^(-2x)');
  assert.ok(uni.includes('<sup>+∞</sup><sub>0</sub>'));
  assert.ok(uni.includes('e<sup>−2(x+y)</sup>'));
});

test('中文指数、化学电荷和填空横线不被误改', () => {
  assert.ok(formatMathText('Ka1/Ka2≥10的-4次方').includes('10<sup>−4</sup>'));
  assert.ok(formatMathText('CO3^2-和OH-').includes('CO3<sup>2−</sup>'));
  const blanks = formatMathText('填空：____? ______反应');
  assert.equal(blanks, '填空：____? ______反应');
  assert.ok(!formatMathText('ρ_XY·√D(X)').includes('_XY'));
  assert.ok(formatMathText('p_ij=p_i·p_·j').includes('p<sub>·j</sub>'));
});

test('单位、化学式斜杠不误判为分数', () => {
  const s = formatMathText('浓度0.01mol/L，mg/L，LD50/ED50，NaOH/H₂O，H₂/Pd，√/×');
  assert.ok(!s.includes('math-frac'), '单位/化学式里的斜杠不应变成分数：' + s);
  assert.ok(s.includes('NaOH/H₂O'));
  assert.ok(s.includes('√/×'));
});

test('formatMathHtml 保留原 HTML 标签、图片与转义符', () => {
  const html = '<p><strong>解析：</strong>由 f_Y(y)={(1/2)e^{-y/2}，y&gt;0；0，其他} 得 &lt;x&gt;</p><img src="data:image/png;base64,AAA" alt="图">';
  const out = formatMathHtml(html);
  assert.ok(out.startsWith('<p><strong>解析：</strong>'));
  assert.ok(out.includes('f<sub>Y</sub>(y)'));
  assert.ok(out.includes('e<sup>−y/2</sup>'));
  assert.ok(out.includes('&lt;x&gt;'), '原有转义符应保留');
  assert.ok(out.includes('<img src="data:image/png;base64,AAA" alt="图">'));
  assert.ok(!out.includes('&amp;lt;'));
});