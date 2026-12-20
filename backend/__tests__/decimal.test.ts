import { expect, it } from 'vitest';
import { addDecimalStrings, compareDecimalStrings, divideDecimalString, sumDecimalStrings } from '../shared/decimal';
import { addDecimalStrings as awsAdd } from '../functions/cost-explorer-api/aws-adapter';

it('preserves small differences beyond floating point precision', () => {
  expect(addDecimalStrings('9007199254740993', '-0.001')).toBe('9007199254740992.999');
  expect(compareDecimalStrings('-0.01001', '-0.01')).toBe(-1);
  expect(sumDecimalStrings(['0.1', '0.2', '-0.300'])).toBe('0');
  expect(divideDecimalString('-1', 3)).toBe('-0.333333333333');
});

it('keeps invalid decimal errors provider independent and maps them at the AWS boundary', () => {
  expect(() => addDecimalStrings('1e2', '0')).toThrow(Error);
  expect(() => awsAdd('1e2', '0')).toThrow(expect.objectContaining({ code: 'INVALID_COST_QUERY' }));
});
