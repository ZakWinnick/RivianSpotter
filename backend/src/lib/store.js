'use strict';
// Storage for the single DynamoDB table, behind a small interface so tests can use memory.
// Items are plain objects with `pk` and `sk`.

function createDynamoStore(tableName) {
  // The AWS SDK v3 ships with the Lambda Node.js runtime, so it is required only here.
  const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient, BatchGetCommand, GetCommand, PutCommand, DeleteCommand, QueryCommand, TransactWriteCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  return {
    async get(pk, sk) { return (await doc.send(new GetCommand({ TableName: tableName, Key: { pk, sk }, ConsistentRead: true }))).Item || null; },
    async put(item, { ifAbsent = false } = {}) {
      try {
        await doc.send(new PutCommand({ TableName: tableName, Item: item,
          ...(ifAbsent ? { ConditionExpression: 'attribute_not_exists(pk)' } : {}) }));
        return true;
      } catch (error) { if (error.name === 'ConditionalCheckFailedException') return false; throw error; }
    },
    /** Writes `item` only if the stored item's `field` still equals `expected` (or is absent when expected is null). */
    async putIf(item, field, expected) {
      try {
        await doc.send(new PutCommand({ TableName: tableName, Item: item,
          ConditionExpression: expected === null ? 'attribute_not_exists(pk)' : '#f = :v',
          ...(expected === null ? {} : { ExpressionAttributeNames: { '#f': field }, ExpressionAttributeValues: { ':v': expected } }) }));
        return true;
      } catch (error) { if (error.name === 'ConditionalCheckFailedException') return false; throw error; }
    },
    async delete(pk, sk) { await doc.send(new DeleteCommand({ TableName: tableName, Key: { pk, sk } })); },
    /** Deletes only while `field` still equals `expected`; returns whether it did. */
    async deleteIf(pk, sk, field, expected) {
      try {
        await doc.send(new DeleteCommand({ TableName: tableName, Key: { pk, sk }, ConditionExpression: '#f = :v',
          ExpressionAttributeNames: { '#f': field }, ExpressionAttributeValues: { ':v': expected } }));
        return true;
      } catch (error) { if (error.name === 'ConditionalCheckFailedException') return false; throw error; }
    },
    async query(pk, prefix = '') {
      const items = []; let start;
      do {
        const page = await doc.send(new QueryCommand({ TableName: tableName, ConsistentRead: true, ExclusiveStartKey: start,
          KeyConditionExpression: prefix ? 'pk = :pk AND begins_with(sk, :p)' : 'pk = :pk',
          ExpressionAttributeValues: prefix ? { ':pk': pk, ':p': prefix } : { ':pk': pk } }));
        items.push(...(page.Items || [])); start = page.LastEvaluatedKey;
      } while (start);
      return items;
    },
    /** Up to 100 items by key, in no particular order. */
    async batchGet(keys) {
      if (!keys.length) return [];
      const out = []; let pending = keys.map(({ pk, sk }) => ({ pk, sk }));
      for (let attempt = 0; pending.length && attempt < 5; attempt++) {
        const res = await doc.send(new BatchGetCommand({ RequestItems: { [tableName]: { Keys: pending, ConsistentRead: true } } }));
        out.push(...(res.Responses?.[tableName] || []));
        pending = res.UnprocessedKeys?.[tableName]?.Keys || [];
      }
      if (pending.length) throw new Error('batchGet left keys unprocessed');
      return out;
    },
    /** Items on the change index for `owner` with `changedAt` after `since`, oldest first, a page at a time. */
    async changesAfter(owner, since, limit, startKey) {
      const res = await doc.send(new QueryCommand({ TableName: tableName, IndexName: 'byChange', Limit: limit,
        ExclusiveStartKey: startKey, KeyConditionExpression: 'changeOwner = :o AND changedAt > :s',
        ExpressionAttributeValues: { ':o': owner, ':s': since } }));
      return { items: res.Items || [], next: res.LastEvaluatedKey };
    },
    /** Keys (and session IDs) under `pk`, a page at a time, without the payloads. */
    async keysPage(pk, limit, startKey) {
      const res = await doc.send(new QueryCommand({ TableName: tableName, ConsistentRead: true, Limit: limit, ExclusiveStartKey: startKey,
        KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': pk },
        ProjectionExpression: 'pk, sk, sessionId, postId' }));
      return { items: res.Items || [], next: res.LastEvaluatedKey };
    },
    /**
     * Creates `item` and adds one to a counter in one transaction, only if the item doesn't exist
     * and the counter stays at or under `max`. Returns 'created', 'exists' or 'full'. Nothing is
     * held ahead of the write, so a failed or timed-out request can't leave the counter too high.
     */
    async createCounted(item, counter, max) {
      try {
        await doc.send(new TransactWriteCommand({ TransactItems: [
          { Put: { TableName: tableName, Item: item, ConditionExpression: 'attribute_not_exists(pk)' } },
          { Update: { TableName: tableName, Key: { pk: counter.pk, sk: counter.sk }, UpdateExpression: 'ADD #f :one',
            ConditionExpression: 'attribute_not_exists(#f) OR #f < :max',
            ExpressionAttributeNames: { '#f': counter.field }, ExpressionAttributeValues: { ':one': 1, ':max': max } } },
        ] }));
        return 'created';
      } catch (error) {
        if (error.name !== 'TransactionCanceledException') throw error;
        const [put, count] = error.CancellationReasons || [];
        if (put?.Code === 'ConditionalCheckFailed') return 'exists';
        if (count?.Code === 'ConditionalCheckFailed') return 'full';
        throw error;
      }
    },
    async increment(pk, sk, field, by = 1) {
      const out = await doc.send(new UpdateCommand({ TableName: tableName, Key: { pk, sk },
        UpdateExpression: 'ADD #f :n', ExpressionAttributeNames: { '#f': field }, ExpressionAttributeValues: { ':n': by }, ReturnValues: 'UPDATED_NEW' }));
      return out.Attributes[field];
    },
    async transact(puts) {
      await doc.send(new TransactWriteCommand({ TransactItems: puts.map((p) => ({ Put: { TableName: tableName, Item: p.item,
        ...(p.ifAbsent ? { ConditionExpression: 'attribute_not_exists(pk)' } : {}) } })) }));
    },
  };
}

function createMemoryStore() {
  const rows = new Map();
  const key = (pk, sk) => `${pk}\u0000${sk}`;
  const clone = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));
  return {
    rows,
    async get(pk, sk) { return clone(rows.get(key(pk, sk))); },
    async put(item, { ifAbsent = false } = {}) {
      if (ifAbsent && rows.has(key(item.pk, item.sk))) return false;
      rows.set(key(item.pk, item.sk), clone(item)); return true;
    },
    async putIf(item, field, expected) {
      const current = rows.get(key(item.pk, item.sk));
      if (expected === null ? current : (!current || current[field] !== expected)) return false;
      rows.set(key(item.pk, item.sk), clone(item)); return true;
    },
    async delete(pk, sk) { rows.delete(key(pk, sk)); },
    async deleteIf(pk, sk, field, expected) {
      const row = rows.get(key(pk, sk));
      if (!row || row[field] !== expected) return false;
      rows.delete(key(pk, sk)); return true;
    },
    async query(pk, prefix = '') {
      return [...rows.values()].filter((r) => r.pk === pk && r.sk.startsWith(prefix))
        .sort((a, b) => (a.sk < b.sk ? -1 : a.sk > b.sk ? 1 : 0)).map(clone);
    },
    async batchGet(keys) {
      // DynamoDB refuses a batch that names the same key twice; so does this stand-in.
      if (new Set(keys.map(({ pk, sk }) => key(pk, sk))).size !== keys.length) throw new Error('ValidationException: duplicate keys');
      return keys.map(({ pk, sk }) => clone(rows.get(key(pk, sk)))).filter(Boolean);
    },
    async changesAfter(owner, since, limit, startKey) {
      const all = [...rows.values()].filter((r) => r.changeOwner === owner && r.changedAt > since)
        .sort((a, b) => a.changedAt - b.changedAt || (a.sk < b.sk ? -1 : 1));
      const from = startKey ? all.findIndex((r) => r.pk === startKey.pk && r.sk === startKey.sk) + 1 : 0;
      const page = all.slice(from, from + limit);
      const last = page[page.length - 1];
      return { items: page.map(clone), next: from + limit < all.length && last ? { pk: last.pk, sk: last.sk } : undefined };
    },
    async keysPage(pk, limit, startKey) {
      const all = [...rows.values()].filter((r) => r.pk === pk).sort((a, b) => (a.sk < b.sk ? -1 : 1));
      const from = startKey ? all.findIndex((r) => r.sk === startKey.sk) + 1 : 0;
      const page = all.slice(from, from + limit);
      return { items: page.map(({ pk: p, sk, sessionId, postId }) => ({ pk: p, sk, sessionId, postId })),
        next: from + limit < all.length ? { pk, sk: page[page.length - 1].sk } : undefined };
    },
    async createCounted(item, counter, max) {
      if (rows.has(key(item.pk, item.sk))) return 'exists';
      const row = rows.get(key(counter.pk, counter.sk)) || { pk: counter.pk, sk: counter.sk };
      if ((row[counter.field] || 0) >= max) return 'full';
      if (this.failCreate) throw new Error('write failed');
      row[counter.field] = (row[counter.field] || 0) + 1; rows.set(key(counter.pk, counter.sk), row);
      rows.set(key(item.pk, item.sk), clone(item)); return 'created';
    },
    async increment(pk, sk, field, by = 1) {
      const row = rows.get(key(pk, sk)) || { pk, sk };
      row[field] = (row[field] || 0) + by; rows.set(key(pk, sk), row); return row[field];
    },
    async transact(puts) {
      if (puts.some((p) => p.ifAbsent && rows.has(key(p.item.pk, p.item.sk)))) {
        const error = new Error('Transaction cancelled'); error.name = 'TransactionCanceledException'; throw error;
      }
      for (const p of puts) rows.set(key(p.item.pk, p.item.sk), clone(p.item));
    },
  };
}

module.exports = { createDynamoStore, createMemoryStore };
