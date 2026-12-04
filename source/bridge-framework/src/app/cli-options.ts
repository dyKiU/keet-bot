export function flag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index >= 0) {
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
    if (value.trim().length === 0) throw new Error(`${name} requires a non-empty value`);
    return value;
  }

  const inline = argv.find((arg) => arg.startsWith(`${name}=`));
  if (inline === undefined) return undefined;
  const value = inline.slice(name.length + 1);
  if (!value) throw new Error(`${name} requires a value`);
  if (value.trim().length === 0) throw new Error(`${name} requires a non-empty value`);
  return value;
}

export function boolFlag(argv: string[], name: string): boolean {
  return argv.includes(name);
}

export function envString(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name];
  if (value === undefined) return undefined;
  if (value.trim().length === 0) throw new Error(`${name} must be a non-empty string`);
  return value;
}

export function rejectUnknownOptions(
  argv: string[],
  allowed: Set<string>,
  valueOptions = new Set<string>(),
): void {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const option = splitInlineOption(arg);
    const flagName = option?.flag ?? arg;
    if (!flagName.startsWith("-")) throw new Error(`Unexpected argument: ${arg}`);
    if (!allowed.has(flagName)) throw new Error(`Unknown option: ${arg}`);
    if (option && !valueOptions.has(flagName)) throw new Error(`${flagName} does not accept a value`);
    if (!option && valueOptions.has(flagName)) index += 1;
  }
}

function splitInlineOption(arg: string): { flag: string; value: string } | undefined {
  if (!arg.startsWith("--")) return undefined;
  const equals = arg.indexOf("=");
  if (equals < 0) return undefined;
  return { flag: arg.slice(0, equals), value: arg.slice(equals + 1) };
}
