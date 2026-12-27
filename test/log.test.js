/*
 * Garante que o log nunca mostra senha nem token, pelos dois caminhos: valores
 * registrados por hide() e pares "nome: valor" com nome sensível.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { clearSecrets, hide, log } from "../src/log.js";

function capturar(fn) {
  const out = []; const o = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (s) => out.push(s);
  try { fn(); } finally { Object.assign(console, o); }
  return out.join("\n");
}

test("hide() some com o valor em qualquer texto", () => {
  clearSecrets(); hide("senha-secreta-123", "token-abcdef");
  const out = capturar(() => { log.info("entrando com senha-secreta-123"); log.erro("usando token-abcdef agora"); });
  assert.ok(!out.includes("senha-secreta-123"));
  assert.ok(!out.includes("token-abcdef"));
  assert.ok(out.includes("•••"));
});

test("pares nome:valor sensíveis são mascarados mesmo sem hide()", () => {
  clearSecrets();
  const out = capturar(() => { log.info('{"password":"ABCdef123","usuario":"joao"}'); log.info("token=xyz987"); });
  assert.ok(!out.includes("ABCdef123"));
  assert.ok(!out.includes("xyz987"));
  assert.ok(out.includes("joao"), "o que não é segredo continua visível");
});
