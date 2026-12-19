import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { describe, expect, it } from 'vitest';

import {
  transitionAwsInvoiceJobState,
  transitionJobState,
} from '../shared/metadata';

// `conflict` and `state` are DynamoDB reserved words: DynamoDB rejects the whole
// update when either appears bare in an expression, which left jobs stuck in
// PROCESSING until the browser timed out. It also rejects a declared
// #placeholder that no expression uses.
const JOB_ID = '8193504f-8e42-43a4-b780-061601a02572';
const AT = '2026-12-19T03:39:49.000Z';

interface UpdateInput {
  ConditionExpression: string;
  UpdateExpression: string;
  ExpressionAttributeNames: Record<string, string>;
  ExpressionAttributeValues: Record<string, unknown>;
}

function recordingClient() {
  const inputs: UpdateInput[] = [];
  const client = {
    send: async (command: { input: UpdateInput }) => {
      inputs.push(command.input);
      return {};
    },
  } as unknown as DynamoDBDocumentClient;
  return { client, inputs };
}

function expectValidNames(input: UpdateInput) {
  const expressions = `${input.ConditionExpression} ${input.UpdateExpression}`;
  expect(expressions).not.toMatch(/(?<![#:\w])(conflict|state)\b/i);
  const used = new Set(expressions.match(/#\w+/g) ?? []);
  expect(new Set(Object.keys(input.ExpressionAttributeNames))).toEqual(used);
}

describe('job transitions use names DynamoDB accepts', () => {
  it('records a statement conflict', async () => {
    const { client, inputs } = recordingClient();
    const conflict = { cardLast4: '9674', year: 2026, month: 11 };
    await transitionJobState(client, 'table', JOB_ID, 'PROCESSING', 'CONFLICT', AT, { conflict });
    expectValidNames(inputs[0]);
    expect(inputs[0].UpdateExpression).toContain('#conflict = :conflict');
    expect(inputs[0].ExpressionAttributeNames['#conflict']).toBe('conflict');
    expect(inputs[0].ExpressionAttributeValues[':conflict']).toEqual(conflict);
  });

  it('records an invoice conflict', async () => {
    const { client, inputs } = recordingClient();
    const conflict = { year: 2026, month: 11 };
    await transitionAwsInvoiceJobState(client, 'table', JOB_ID, 'PROCESSING', 'CONFLICT', AT, {
      errorCode: 'INVOICE_CONFLICT',
      conflict,
    });
    expectValidNames(inputs[0]);
    expect(inputs[0].UpdateExpression).toContain('#conflict = :conflict');
    expect(inputs[0].ExpressionAttributeNames['#conflict']).toBe('conflict');
    expect(inputs[0].ExpressionAttributeValues[':conflict']).toEqual(conflict);
  });

  it('declares no unused name when there is no conflict', async () => {
    const { client, inputs } = recordingClient();
    await transitionJobState(client, 'table', JOB_ID, 'PROCESSING', 'SUCCEEDED', AT, {
      statementId: '9674-2026-11',
    });
    await transitionAwsInvoiceJobState(client, 'table', JOB_ID, 'PROCESSING', 'FAILED', AT, {
      errorCode: 'INVALID_PDF',
    });
    inputs.forEach(expectValidNames);
  });
});
