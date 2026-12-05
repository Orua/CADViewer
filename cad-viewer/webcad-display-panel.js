const englishNames = {
  design: 'Design colors', 'light-gold': 'Light gold', nickel: 'Bright nickel', '24k-gold': '24K gold',
  gunmetal: 'Gunmetal', 'matt-nickel': 'Matte nickel', 'rose-gold': 'Rose gold', 'silver-925': 'Sterling silver',
  'white-gold-18k': '18K white gold', 'matt-light-gold': 'Matte light gold', 'matt-24k-gold': 'Matte 24K gold',
  'matt-gunmetal': 'Matte gunmetal', 'antique-brass': 'Antique brass', 'antique-silver': 'Antique silver',
};
const commonFinishes = ['design', 'light-gold', 'nickel', '24k-gold'];
const modeIcons = [
  ['edges', '实体与边线', 'Shaded with edges', 'M12 3 21 8v8l-9 5-9-5V8l9-5ZM3 8l9 5 9-5M12 13v8', 'none'],
  ['solid', '实体', 'Shaded', 'M12 3 21 8v8l-9 5-9-5V8l9-5Z', 'currentColor'],
  ['wire', '线框', 'Wireframe', 'M12 3 21 8v8l-9 5-9-5V8l9-5ZM3 8l9 5 9-5M12 13v8M12 3v8l9 5M12 11l-9 5', 'none'],
  ['transparentEdges', '透明与边线', 'Transparent with edges', 'M12 3 21 8v8l-9 5-9-5V8l9-5ZM3 8l9 5 9-5M12 13v8M12 3v8l9 5M12 11l-9 5', 'currentColor'],
];
function node(tag, className) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  return element;
}
function choice(label) {
  const button = node('button', 'model-icon-choice');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  return button;
}
function selected(button, active) {
  button.setAttribute('aria-pressed', String(active));
}
function row(label) {
  const group = node('div', 'model-icon-row');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);
  return group;
}
function swatch(rgb) {
  if (!rgb) return '#aac4d9';
  const srgb = rgb.map(value => Math.round(255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055)));
  return `rgb(${srgb.join(', ')})`;
}
function cubeIcon(d, fill, translucent) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.5');
  path.setAttribute('stroke-linejoin', 'round');
  path.setAttribute('fill', fill);
  if (translucent) path.setAttribute('fill-opacity', '.18');
  svg.append(path);
  return svg;
}

export function showWebCadDisplayPanel(panel, model, selectFinish, language) {
  const say = (zh, en) => language === 'zh-CN' ? zh : en;
  for (const child of panel.querySelectorAll('.finish-group-label, .finish-grid, .finish-help')) child.hidden = true;
  const previous = panel.querySelector('[data-webcad-display]');
  const open = previous?.querySelector('details').open ?? false;
  previous?.remove();
  const root = node('div');
  root.dataset.webcadDisplay = '';
  panel.querySelector('.sidebar-heading').after(root);
  const primary = row(say('常用材质', 'Common finishes'));
  const more = node('details');
  more.open = open;
  const summary = node('summary');
  summary.textContent = say('更多', 'More');
  const other = row(say('其他材质', 'Other finishes'));
  const modes = row(say('显示方式', 'Display modes'));
  const update = () => {
    for (const button of root.querySelectorAll('[data-webcad-finish]')) selected(button, model.finish === button.dataset.webcadFinish);
    for (const button of modes.children) selected(button, model.mode === button.dataset.webcadMode);
  };
  for (const id of model.runtime.FINISH_KEYS) {
    const finish = model.runtime.METAL_FINISHES[id];
    const preset = model.runtime.DEFAULT_METAL_CONFIG.materials.find(item => item.id === id);
    const label = say(finish.label, preset?.label === finish.label ? englishNames[id] : finish.label) || finish.label;
    const button = choice(label);
    button.dataset.webcadFinish = id;
    const sample = node('span', 'model-icon-swatch');
    sample.style.setProperty('--metal', swatch(finish.color));
    sample.setAttribute('aria-hidden', 'true');
    button.append(sample);
    button.addEventListener('click', () => { selectFinish(id); update(); });
    (commonFinishes.includes(id) ? primary : other).append(button);
  }
  for (const [id, zh, en, d, fill] of modeIcons) {
    const button = choice(say(zh, en));
    button.dataset.webcadMode = id;
    button.append(cubeIcon(d, fill, id === 'transparentEdges'));
    button.addEventListener('click', () => { model.setDisplay(id); update(); });
    modes.append(button);
  }
  more.append(summary, other, modes);
  root.append(primary, more);
  update();
}