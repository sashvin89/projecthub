const VALID_LEVELS = new Set(["Beginner", "Intermediate", "Advanced"]);
const REQUIRED_ARRAYS = ["boards", "parts", "wiring", "steps", "install", "libraries", "testing", "troubleshooting", "safety"];

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
  }
}

export function normalizeName(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function requireText(project, key, minLength, maxLength = 3000) {
  const value = project[key];
  if (typeof value !== "string" || value.trim().length < minLength || value.length > maxLength) {
    throw new ValidationError(`The generated project is missing a usable ${key.replaceAll("_", " ")}.`);
  }
}

function balancedCode(code) {
  const stack = [];
  const pairs = { ")": "(", "]": "[", "}": "{" };
  let quote = "";
  let escaped = false;
  let lineComment = false;
  let blockComment = false;

  for (let i = 0; i < code.length; i += 1) {
    const char = code[i];
    const next = code[i + 1];
    if (lineComment) {
      if (char === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === "/" && next === "/") {
      lineComment = true;
      i += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      blockComment = true;
      i += 1;
      continue;
    }
    if (char === "\"" || char === "'") {
      quote = char;
      continue;
    }
    if ("([{".includes(char)) stack.push(char);
    else if (")]}".includes(char) && stack.pop() !== pairs[char]) return false;
  }
  return stack.length === 0 && !quote && !blockComment;
}

function pinDefinedInWiring(pin, method, boards, wiringText) {
  const upper = pin.toUpperCase().replace(/\s+/g, "");
  if (/^(?:A\d+|D\d+|GPIO\d+)$/.test(upper)) {
    const number = upper.match(/\d+/)[0];
    const variants = [upper, `GPIO${number}`, `D${number}`, number];
    if (upper.startsWith("A") || method === "analogRead" || method === "analogWrite") variants.push(`A${number}`);
    return variants.some(candidate => new RegExp(`(^|[^A-Z0-9])${candidate}([^A-Z0-9]|$)`, "i").test(wiringText));
  }
  if (/^\d+$/.test(upper)) {
    const number = Number(upper);
    const esp32 = boards.some(board => /esp32/i.test(board));
    const variants = method === "analogRead" || method === "analogWrite"
      ? [`A${number}`, `GPIO${number}`, upper]
      : esp32 ? [`GPIO${number}`, upper, `D${number}`] : [`D${number}`, upper, `GPIO${number}`];
    return variants.some(candidate => new RegExp(`(^|[^A-Z0-9])${candidate}([^A-Z0-9]|$)`, "i").test(wiringText));
  }
  return new RegExp(`(^|[^A-Z0-9_])${upper}([^A-Z0-9_]|$)`, "i").test(wiringText);
}

function validatePinUse(code, wiring, boards) {
  const wiringText = wiring.flat().join(" ").toUpperCase();
  const declarations = new Map();
  const declarationPattern = /(?:\bconst\s+(?:(?:unsigned\s+)?(?:int|byte|uint8_t|uint16_t))\s+|#\s*define\s+)([A-Za-z_]\w*)\s*(?:=\s*|\s+)(GPIO\s*\d+|D\d+|A\d+|\d+)/g;
  for (const match of code.matchAll(declarationPattern)) declarations.set(match[1], match[2].replace(/\s+/g, ""));

  const callPattern = /\b(pinMode|digitalWrite|digitalRead|analogRead|analogWrite|tone|noTone|pulseIn|ledcWrite|ledcAttach)\s*\(\s*([^,)\s]+)/g;
  for (const match of code.matchAll(callPattern)) {
    const method = match[1];
    const argument = match[2].replace(/\s+/g, "");
    const pin = declarations.get(argument) ?? argument;
    if (!pinDefinedInWiring(pin, method, boards, wiringText)) {
      throw new ValidationError(`Code pin ${argument} is not shown in the wiring instructions.`);
    }
  }
  const attachPattern = /\.attach\s*\(\s*([^,)\s]+)/g;
  for (const match of code.matchAll(attachPattern)) {
    const argument = match[1].replace(/\s+/g, "");
    const pin = declarations.get(argument) ?? argument;
    if (!pinDefinedInWiring(pin, "attach", boards, wiringText)) {
      throw new ValidationError(`Code pin ${argument} is not shown in the wiring instructions.`);
    }
  }
}

function validatePartWiring(parts, wiring) {
  const wiringWords = normalizeName(wiring.flat().join(" ")).split(" ");
  const ignored = new Set(["arduino", "uno", "nano", "mega", "esp32", "esp8266", "devkit", "board", "jumper", "wires", "breadboard", "usb", "cable", "with", "and", "for", "the", "x", "ohm", "volt", "volts", "v", "ma", "amp", "amps", "supply"]);
  for (const part of parts) {
    const description = part.replace(/^\s*\d+\s*x\s*/i, "");
    const keywords = normalizeName(description).split(" ").filter(word => word.length > 2 && !ignored.has(word) && !/^\d+$/.test(word));
    if (keywords.length && !keywords.some(word => wiringWords.includes(word))) {
      throw new ValidationError(`Wiring does not mention the component “${description}”.`);
    }
  }
}

export function validateProject(project) {
  if (!project || typeof project !== "object" || Array.isArray(project)) {
    throw new ValidationError("The AI did not return a project object.");
  }
  requireText(project, "name", 4, 80);
  if (/[\r\n\u0000-\u001f]/.test(project.name)) throw new ValidationError("The project title contains unsupported characters.");
  requireText(project, "description", 30, 800);
  requireText(project, "category", 2, 60);
  requireText(project, "time", 2, 40);
  requireText(project, "working_principle", 40, 2000);
  if (!VALID_LEVELS.has(project.level)) throw new ValidationError("The project difficulty level is missing or invalid.");

  for (const field of REQUIRED_ARRAYS) {
    if (!Array.isArray(project[field])) throw new ValidationError(`The project is missing its ${field} list.`);
  }
  if (!project.boards.length || project.boards.some(board => typeof board !== "string" || !board.trim())) {
    throw new ValidationError("The project must name at least one supported board.");
  }
  if (project.boards.some(board => !/arduino|esp32|esp8266/i.test(board))) {
    throw new ValidationError("Only Arduino, ESP32, and ESP8266 boards are supported.");
  }
  if (project.parts.length < 2 || project.parts.length > 30 || project.parts.some(part => typeof part !== "string" || !/^\s*\d+\s*x\s+\S/i.test(part))) {
    throw new ValidationError("Every component must be listed with a quantity, such as “1 x LED”.");
  }
  if (project.wiring.length < 2 || project.wiring.some(row => !Array.isArray(row) || row.length !== 2 || row.some(value => typeof value !== "string" || !value.trim()))) {
    throw new ValidationError("Wiring must contain at least two complete from/to connections.");
  }
  if (project.steps.length < 4 || project.steps.some(step => typeof step !== "string" || step.trim().length < 8)) {
    throw new ValidationError("The project needs at least four clear build steps.");
  }
  for (const field of ["install", "libraries", "testing", "troubleshooting", "safety"]) {
    if (project[field].some(item => typeof item !== "string" || !item.trim())) {
      throw new ValidationError(`The ${field} list contains an empty or invalid instruction.`);
    }
  }
  if (project.install.length < 1 || project.testing.length < 1 || project.troubleshooting.length < 2) {
    throw new ValidationError("Installation, testing, or troubleshooting instructions are incomplete.");
  }
  if (project.safety.length < 2) throw new ValidationError("At least two safety notes are required.");
  if (typeof project.code !== "string" || project.code.length < 50 || project.code.length > 18000) {
    throw new ValidationError("The generated Arduino code is missing or too short.");
  }
  if (!/\bvoid\s+setup\s*\(/.test(project.code) || !/\bvoid\s+loop\s*\(/.test(project.code)) {
    throw new ValidationError("The code must contain Arduino setup() and loop() functions.");
  }
  if (!balancedCode(project.code)) throw new ValidationError("The generated code has unbalanced braces, brackets, or parentheses.");

  const safetyText = project.safety.join(" ").toLowerCase();
  if (!/low[- ]voltage/.test(safetyText) || !/unplug|disconnect.*power|power.*off/.test(safetyText) || !/mains/.test(safetyText)) {
    throw new ValidationError("Safety notes must cover low voltage, disconnecting power, and avoiding mains electricity.");
  }
  const operationalText = [project.description, project.working_principle, ...project.parts, ...project.wiring.flat(), ...project.steps, project.code].join(" ");
  if (/\b(?:120|230)\s*v\b|\b(?:mains|wall outlet|household ac)\b/i.test(operationalText)) {
    throw new ValidationError("Projects involving household or mains voltage are not accepted.");
  }

  validatePartWiring(project.parts, project.wiring);
  validatePinUse(project.code, project.wiring, project.boards);
  return project;
}

function titleTokens(value) {
  return new Set(normalizeName(value).split(" ").filter(token => token.length > 1));
}

export function findDuplicate(project, existing) {
  const title = normalizeName(project.name);
  if (!title) return null;
  for (const item of existing) {
    if (normalizeName(item.name ?? item.title) === title) return item.name ?? item.title;
    const left = titleTokens(project.name);
    const right = titleTokens(item.name ?? item.title ?? "");
    if (left.size >= 3 && right.size >= 3) {
      const intersection = [...left].filter(token => right.has(token)).length;
      const similarity = intersection / new Set([...left, ...right]).size;
      if (similarity >= 0.8) return item.name ?? item.title;
    }
  }
  return null;
}

export function safeSlug(value) {
  return normalizeName(value).replaceAll(" ", "-").slice(0, 70);
}
