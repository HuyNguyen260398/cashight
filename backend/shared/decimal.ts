export class InvalidDecimalError extends Error {}

interface ParsedDecimal {
  integer: bigint;
  scale: number;
}

function parseDecimal(value: string): ParsedDecimal {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw new InvalidDecimalError('Invalid decimal');
  const fraction = match[3] ?? '';
  const digits = `${match[2]}${fraction}`;
  const integer = BigInt(`${match[1]}${digits}`);
  return { integer, scale: fraction.length };
}

function powerOfTen(exponent: number): bigint {
  return BigInt(10) ** BigInt(exponent);
}

function formatDecimal({ integer, scale }: ParsedDecimal): string {
  const negative = integer < BigInt(0);
  const absolute = negative ? -integer : integer;
  if (scale === 0) return `${negative ? '-' : ''}${absolute}`;
  const padded = absolute.toString().padStart(scale + 1, '0');
  const whole = padded.slice(0, -scale);
  const fraction = padded.slice(-scale).replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

export function addDecimalStrings(left: string, right: string): string {
  const first = parseDecimal(left);
  const second = parseDecimal(right);
  const scale = Math.max(first.scale, second.scale);
  return formatDecimal({
    integer:
      first.integer * powerOfTen(scale - first.scale) +
      second.integer * powerOfTen(scale - second.scale),
    scale,
  });
}

export function sumDecimalStrings(values: string[]): string {
  return values.reduce(addDecimalStrings, '0');
}

export function compareDecimalStrings(left: string, right: string): number {
  const first = parseDecimal(left);
  const second = parseDecimal(right);
  const scale = Math.max(first.scale, second.scale);
  const leftInteger = first.integer * powerOfTen(scale - first.scale);
  const rightInteger = second.integer * powerOfTen(scale - second.scale);
  if (leftInteger < rightInteger) return -1;
  if (leftInteger > rightInteger) return 1;
  return 0;
}

export function divideDecimalString(value: string, divisor: number): string {
  if (divisor <= 0) return '0';
  const parsed = parseDecimal(value);
  const precision = 12;
  return formatDecimal({
    integer:
      (parsed.integer * powerOfTen(precision)) / BigInt(divisor),
    scale: parsed.scale + precision,
  });
}
