const APPEARANCE_KEY = 'appearance';
const FONTS = {
  netflix: { label: 'Netflix', stack: '"Netflix Sans","Helvetica Neue",Helvetica,Arial,sans-serif' },
  segoe: { label: 'Segoe UI', stack: '"Segoe UI Variable Text","Segoe UI",system-ui,sans-serif' },
  sfPro: { label: 'SF Pro Display', stack: '"SF Pro Display",system-ui,sans-serif' },
  inter: { label: 'Inter', stack: 'Inter,system-ui,sans-serif' },
  verdana: { label: 'Verdana', stack: 'Verdana,sans-serif' },
  trebuchet: { label: 'Trebuchet', stack: '"Trebuchet MS",sans-serif' },
  georgia: { label: 'Georgia', stack: 'Georgia,serif' },
  consolas: { label: 'Consolas', stack: 'Consolas,monospace' },
};

function buildOutlineShadow() {
  return Array.from({ length: 16 }, (_, i) => {
    const angle = (i * Math.PI) / 8;
    return `${(Math.cos(angle) * 0.06).toFixed(3)}em ${(Math.sin(angle) * 0.06).toFixed(3)}em 0 #000`;
  }).join();
}

const EDGE_SHADOWS = {
  netflix: '0 0 .2em #000',
  strong: '0 0 .12em #000,0 .05em .1em #000,0 0 .3em rgba(0,0,0,.8)',
  outline: buildOutlineShadow(),
  none: 'none',
};
const PRESETS = {
  netflix: {
    baseSize: 4.4,
    font: 'netflix',
    size: 100,
    weight: '700',
    color: '#ffffff',
    edge: 'netflix',
    background: 'transparent',
    position: 6,
    second: 'above',
  },
  original: {
    baseSize: 4.2,
    font: 'segoe',
    size: 100,
    weight: '600',
    color: '#ffffff',
    edge: 'strong',
    background: 'transparent',
    position: 6,
    second: 'above',
  },
};

const appearance = { preset: 'netflix', overrides: { netflix: {}, original: {} } };
const savedAppearance = storage.getJson(APPEARANCE_KEY);
if (PRESETS[savedAppearance?.preset]) {
  appearance.preset = savedAppearance.preset;
  Object.assign(appearance.overrides, savedAppearance.overrides);
}

const settingInputs = document.querySelectorAll('[data-setting]');
const presetButtons = document.querySelectorAll('[data-preset]');
const colorButtons = document.querySelectorAll('[data-color]');

const resolveStyle = (preset) => ({ ...PRESETS[preset], ...appearance.overrides[preset] });

function applyTextStyle(element, style) {
  Object.assign(element.style, {
    fontFamily: (FONTS[style.font] ?? FONTS.netflix).stack,
    fontWeight: style.weight,
    color: style.color,
    textShadow: EDGE_SHADOWS[style.edge],
  });
}

function applyAppearance() {
  const style = resolveStyle(appearance.preset);
  for (const id of ['subtitles-bottom', 'subtitles-top']) {
    applyTextStyle(byId(id), style);
    byId(id).style.setProperty('--font-scale', (style.baseSize * style.size) / 100);
    byId(id).style.setProperty('--subtitle-background', style.background);
  }
  byId('subtitles-bottom').style.setProperty('--subtitle-position', `${style.position}%`);
  settingInputs.forEach((input) => {
    const value = style[input.dataset.setting];
    input.value = value;
    if (input.type !== 'range') return;
    input.style.setProperty('--progress', `${((value - input.min) / (input.max - input.min)) * 100}%`);
    input.nextElementSibling.textContent = `${value}%`;
  });
  colorButtons.forEach((button) => {
    button.style.background = button.dataset.color;
    button.setAttribute('aria-pressed', button.dataset.color === style.color);
  });
  presetButtons.forEach((button) => {
    button.setAttribute('aria-pressed', button.dataset.preset === appearance.preset);
    applyTextStyle(button.querySelector('b'), resolveStyle(button.dataset.preset));
  });
}

function saveAppearance() {
  storage.setJson(APPEARANCE_KEY, appearance);
  applyAppearance();
}

function changeSetting(name, value) {
  invalidateSubtitles();
  appearance.overrides[appearance.preset][name] = value;
  saveAppearance();
}

byId('setting-font').append(...Object.entries(FONTS).map(([key, { label }]) => new Option(label, key)));
settingInputs.forEach((input) => {
  input.oninput = () =>
    changeSetting(input.dataset.setting, input.type === 'range' ? Number(input.value) : input.value);
  input[input.type === 'range' ? 'onpointerup' : 'onchange'] = () => input.blur();
});
colorButtons.forEach((button) => {
  button.onclick = () => changeSetting('color', button.dataset.color);
});
presetButtons.forEach((button) => {
  button.onclick = () => {
    appearance.preset = button.dataset.preset;
    saveAppearance();
  };
});
byId('appearance-reset').onclick = () => {
  appearance.overrides[appearance.preset] = {};
  saveAppearance();
};
applyAppearance();
