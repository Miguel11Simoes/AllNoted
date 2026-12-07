import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizePortugueseTranscript } from '../server/ai.js';

test('Portuguese editing preserves timestamps, original text and segment order across batches', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  const lines = Array.from({ length: 65 }, (_, i) => ({ t: i * 7, text: 'Ela está falando.', recId: 'recording' }));
  try {
    globalThis.fetch = async (_, options) => {
      calls++;
      const request = JSON.parse(options.body);
      assert.match(request.messages[0].content, /pt-PT/);
      assert.match(request.messages[0].content, /Keep unclear words unchanged/);
      const batch = JSON.parse(request.messages[1].content);
      return Response.json({ message: { content: JSON.stringify(batch.map((l) => ({ ...l, text: 'Ela está a falar.' }))) } });
    };
    const result = await normalizePortugueseTranscript(lines);
    assert.equal(calls, 3);
    assert.equal(result.length, lines.length);
    for (let i = 0; i < lines.length; i++) {
      assert.deepEqual(result[i], { ...lines[i], rawText: lines[i].text, text: 'Ela está a falar.' });
      assert.equal(lines[i].text, 'Ela está falando.');
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('Malformed or missing model entries cannot silently discard transcript segments', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const edited of [[], [{ i: 1, text: 'Texto' }], [{ i: 0, text: '' }]]) {
      globalThis.fetch = async () => Response.json({ message: { content: JSON.stringify(edited) } });
      await assert.rejects(normalizePortugueseTranscript([{ t: 10, text: 'Espera aí.' }]), /segmentos inválidos/);
    }
  } finally { globalThis.fetch = originalFetch; }
});
