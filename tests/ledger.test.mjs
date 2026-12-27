// Tests del registro de operaciones, la acción semanal, el CSV y la migración de ajustes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, DEF } from './helpers.mjs';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);
const json = v => JSON.parse(JSON.stringify(v)); // copia fuera del contexto aislado para comparar

test('Resumen de cartera: BTC, reserva, dinero aportado y precio medio', () => {
  const env = load();
  env.run(`LEDGER=[
    {id:'1',d:'2026-01-05',type:'buy',usd:50,btc:0.001,res:0},
    {id:'2',d:'2026-03-02',type:'sell',usd:30,btc:0.0003,res:0},
    {id:'3',d:'2026-06-01',type:'buy',usd:20,btc:0.0004,res:10},
    {id:'4',d:'2026-07-01',type:'res',usd:5,btc:0,res:0}]`);
  const s = env.get('ledgerStats()');
  near(s.btc, 0.001 - 0.0003 + 0.0004);
  near(s.reserve, 30 - 10 + 5);        // ventas − reserva usada + ajustes
  near(s.invested, 50 + 20 - 10 + 5);  // la reserva usada no es dinero nuevo
  near(s.avg, 70 / 0.0014);            // precio medio de todas las compras
});

test('Resumen de cartera: vacío y sin BTC negativo', () => {
  const env = load();
  assert.deepEqual(json(env.get('ledgerStats()')), { btc: 0, reserve: 0, invested: 0, avg: null });
  env.run(`LEDGER=[{id:'1',d:'2026-01-05',type:'sell',usd:10,btc:0.5,res:0}]`);
  assert.equal(env.get('ledgerStats()').btc, 0);
});

test('Acción de la semana por tramos', () => {
  const env = load(), decide = env.get('decide');
  // Multiplicadores y aportación por defecto: los del HTML (DEF), no valores fijos
  assert.deepEqual(json(decide(10, DEF)), { kind: 'buy', mult: DEF.m0, usd: DEF.base * DEF.m0 });
  assert.deepEqual(json(decide(25, DEF)), { kind: 'buy', mult: DEF.m1, usd: DEF.base * DEF.m1 });
  assert.equal(decide(45, DEF).kind, 'hold');
  assert.equal(decide(79.9, DEF).kind, 'hold');
  assert.equal(decide(80, DEF).kind, 'sell');
  assert.equal(decide(100, DEF).kind, 'sell');
  assert.equal(decide(null, DEF).kind, 'none');
  assert.equal(decide(100, { ...DEF, sellAt: 101, m4: 2 }).kind, 'buy'); // 100 cae en el tramo 80–100
});

test('Semana de una operación: de lunes a domingo tras el cierre', () => {
  const env = load(), inWeek = env.get('inWeek');
  assert.equal(inWeek('2026-11-08', '2026-11-08'), false); // el domingo del cierre es de la semana anterior
  assert.equal(inWeek('2026-11-09', '2026-11-08'), true);
  assert.equal(inWeek('2026-11-15', '2026-11-08'), true);
  assert.equal(inWeek('2026-11-16', '2026-11-08'), false);
  env.run("SRC='snap'"); // con la instantánea, la fecha es la del propio lunes
  assert.equal(inWeek('2026-11-09', '2026-11-09'), true);
  assert.equal(inWeek('2026-11-16', '2026-11-09'), false);
});

test('Semanas saltadas: solo cuentan semanas cerradas con compra o venta sin apuntar', () => {
  const env = load();
  // Puntuaciones controladas: Fear & Greed y RSI iguales a la puntuación, el resto sin peso
  env.run(`ROWS=[['2026-10-11',10],['2026-10-18',50],['2026-10-25',30],['2026-11-01',90],['2026-11-08',10]]
    .map(([t,s])=>({t,p:1,fng:s,rsi:s,dd:0,w200:1}))`);
  const c = { ...DEF, wD: 0, wW: 0 };
  env.run(`LEDGER=[{id:'1',d:'2026-10-13',type:'buy',usd:50,btc:0.001,res:0}]`);
  // 11-oct compra (hecha) · 18-oct esperar · 25-oct compra (saltada) · 1-nov venta (saltada) · 8-nov es la semana en curso
  assert.equal(env.get('skipped')(c), 2);
  env.run(`LEDGER.push({id:'2',d:'2026-10-27',type:'buy',usd:10,btc:0.001,res:0})`);
  assert.equal(env.get('skipped')(c), 1);
  env.run(`LEDGER=[{id:'r',d:'2026-10-01',type:'res',usd:5,btc:0,res:0}]`); // los ajustes de reserva no cuentan
  assert.equal(env.get('skipped')(c), 0);
});

test('Validación de operaciones', () => {
  const okOp = load().get('okOp');
  assert.ok(okOp({ d: '2026-01-05', type: 'buy', usd: 10, btc: 0.001, res: 0 }));
  assert.ok(!okOp({ d: '05/01/2026', type: 'buy', usd: 10, btc: 0.001, res: 0 }));
  assert.ok(!okOp({ d: '2026-01-05', type: 'regalo', usd: 10, btc: 0.001, res: 0 }));
  assert.ok(!okOp({ d: '2026-01-05', type: 'buy', usd: NaN, btc: 0.001, res: 0 }));
  assert.ok(!okOp(null));
});

test('El registro guardado se carga y se limpia al arrancar', () => {
  const env = load({ storage: { ledger: JSON.stringify([
    { id: 'a', d: '2026-01-05', type: 'buy', usd: '10', btc: '0.001' },      // números como texto y sin res
    { id: 'b', d: 'mal', type: 'buy', usd: 10, btc: 0.001, res: 0 },         // fecha inválida: se descarta
  ]) } });
  assert.deepEqual(json(env.get('LEDGER')), [{ id: 'a', d: '2026-01-05', type: 'buy', usd: 10, btc: 0.001, res: 0 }]);
  assert.deepEqual(json(load({ storage: { ledger: '{roto' } }).get('LEDGER')), []);
});

test('Guardar el registro lo ordena por fecha y lo persiste', () => {
  const env = load();
  env.run(`LEDGER=[{id:'2',d:'2026-03-01',type:'buy',usd:1,btc:1,res:0},{id:'1',d:'2026-01-01',type:'buy',usd:1,btc:1,res:0}];saveLedger()`);
  assert.deepEqual(JSON.parse(env.store.ledger).map(o => o.id), ['1', '2']);
});

test('CSV: exportar e importar conserva las operaciones', () => {
  const env = load();
  const ops = [
    { id: '1', d: '2026-01-05', type: 'buy', usd: 50, btc: 0.00061234, res: 0 },
    { id: '2', d: '2026-03-02', type: 'sell', usd: 30.5, btc: 0.0003, res: 0 },
    { id: '3', d: '2026-06-01', type: 'buy', usd: 20, btc: 0.0004, res: 10 },
    { id: '4', d: '2026-07-01', type: 'res', usd: -5, btc: 0, res: 0 },
  ];
  const csv = env.get('toCSV')(ops);
  assert.equal(csv.split('\n')[0], 'date,type,usd,btc,from_reserve');
  const back = json(env.get('parseCSV')(csv)).map(({ id, ...o }) => o);
  assert.deepEqual(back, ops.map(({ id, ...o }) => o));
  assert.equal(env.get('parseCSV')(csv.replace(/\n/g, '\r\n') + '\n\n').length, 4); // finales de línea de Windows y líneas vacías
});

test('CSV: rechaza archivos que no son de SatScope o con filas inválidas', () => {
  const parse = load().get('parseCSV');
  assert.throws(() => parse('fecha,importe\n2026-01-01,10'));
  assert.throws(() => parse('date,type,usd,btc,from_reserve\n2026-01-01,regalo,10,0.1,0'));
  assert.throws(() => parse('date,type,usd,btc,from_reserve\n2026-13,buy,10,0.1,0'));
  assert.equal(parse('date,type,usd,btc,from_reserve\n').length, 0);
});

test('Importar no duplica operaciones ya registradas', () => {
  const merge = load().get('mergeOps');
  const a = { id: '1', d: '2026-01-05', type: 'buy', usd: 50, btc: 0.001, res: 0 };
  const b = { id: '2', d: '2026-01-12', type: 'buy', usd: 10, btc: 0.0002, res: 0 };
  const r = merge([a], [{ ...a, id: 'x' }, b, { ...b, id: 'y' }]);
  assert.equal(r.added, 1);
  assert.deepEqual(json(r.list).map(o => o.id), ['1', '2']);
});

test('Migración de ajustes antiguos: solo se conserva lo que el usuario cambió', () => {
  const env = load(), migrate = env.get('migrateCfg'), ids = Object.keys(DEF);
  const old = { base: 5, wF: 35, wD: 40, wW: 15, wR: 15, m0: 5, m1: 1, m2: 0, m3: 0, m4: 0, sellAt: 75, sellPct: 5 };
  assert.deepEqual(json(migrate(old, ids)), { wF: 35 });
  assert.deepEqual(json(migrate({ base: '7', sellAt: 90 }, ids)), { base: 7, sellAt: 90 });
  assert.deepEqual(json(migrate({}, ids)), {});
});

test('Progreso de la semana: compra en varias partes', () => {
  const wp = load().get('weekProgress');
  const cur = { kind: 'buy', usd: 20, btc: 20 / 80000, res: 0 };
  const op = (usd, btc, res = 0) => ({ type: 'buy', usd, btc, res });
  // Sin nada apuntado: el formulario propone la compra entera
  let P = json(wp(cur, [], 80000));
  assert.equal(P.partial, false);
  assert.deepEqual(P.rem, { usd: 20, btc: 20 / 80000, res: 0 });
  // 10 de 20: a medias, falta la otra mitad al precio actual
  P = json(wp(cur, [op(10, 0.000125)], 80000));
  assert.equal(P.partial, true);
  assert.equal(P.done, 10); assert.equal(P.target, 20); assert.equal(P.left, 10);
  assert.deepEqual(P.rem, { usd: 10, btc: 10 / 80000, res: 0 });
  // 19,70 de 20 (menos de 0,50 $): se da por completa
  assert.equal(wp(cur, [op(10, 0.000125), op(9.7, 0.00012)], 80000).partial, false);
  // Más de lo previsto: completa, sin «lo que falta» negativo
  P = json(wp(cur, [op(25, 0.0003)], 80000));
  assert.equal(P.partial, false); assert.equal(P.left, 0);
  assert.equal(P.usd, 25); assert.equal(P.btc, 0.0003);
});

test('Progreso de la semana: la parte que falta usa la reserva que queda', () => {
  const wp = load().get('weekProgress');
  // Objetivo: 20 $ de aportación + 20 $ de reserva = 40 $. Primera parte: 15 $ pagados con 15 $ de reserva
  const P = json(wp({ kind: 'buy', usd: 40, btc: 0.0005, res: 20 }, [{ type: 'buy', usd: 15, btc: 0.0002, res: 15 }], 80000));
  assert.equal(P.partial, true);
  assert.equal(P.rem.usd, 25);
  assert.equal(P.rem.res, 5, 'de los 20 $ de reserva solo quedan 5');
});

test('Progreso de la semana: venta en varias partes (se mide en BTC)', () => {
  const wp = load().get('weekProgress');
  const cur = { kind: 'sell', usd: 0.002 * 80000, btc: 0.002, res: 0 };
  const P = json(wp(cur, [{ type: 'sell', usd: 80, btc: 0.001, res: 0 }], 80000));
  assert.equal(P.partial, true);
  assert.equal(P.left, 0.001);
  assert.deepEqual(P.rem, { usd: 80, btc: 0.001, res: 0 });
  assert.equal(wp(cur, [{ type: 'sell', usd: 159, btc: 0.00199, res: 0 }], 80000).partial, false); // falta < 2 %
});


test('Señal de la semana en curso: del lunes a las 00:00 UTC al domingo', () => {
  const env = load(), isFresh = env.get('isFresh'), weekEnd = env.get('weekEnd');
  assert.equal(isFresh('2026-12-20', Date.UTC(2026, 11, 21)), true);
  assert.equal(isFresh('2026-12-20', Date.UTC(2026, 11, 28) - 1), true);
  assert.equal(isFresh('2026-12-20', Date.UTC(2026, 11, 28)), false);
  assert.equal(weekEnd('2026-12-20'), Date.UTC(2026, 11, 28));
  env.run("SRC='snap'"); // la instantánea fecha la semana en el lunes
  assert.equal(isFresh('2026-11-09', Date.UTC(2026, 10, 15, 23)), true);
  assert.equal(isFresh('2026-11-09', Date.UTC(2026, 11, 27)), false);
  assert.equal(weekEnd('2026-11-09'), Date.UTC(2026, 10, 16));
});

test('La fecha de la operación cae en la semana de la señal aunque el día local y el UTC no coincidan', () => {
  const opDate = load().get('opDate');
  assert.equal(opDate('2026-12-20', '2026-12-23', Date.UTC(2026, 11, 23, 12)), '2026-12-23');
  // España, lunes 28 a las 0:30: en UTC aún es domingo 27 y vale la señal anterior
  assert.equal(opDate('2026-12-20', '2026-12-28', Date.UTC(2026, 11, 27, 23, 30)), '2026-12-27');
  // América, domingo 20 por la noche: en UTC ya es lunes 21 y la señal es la nueva
  assert.equal(opDate('2026-12-20', '2026-12-20', Date.UTC(2026, 11, 21, 1)), '2026-12-21');
  // Señal ya caducada (página abierta desde la semana pasada): se respeta la fecha local
  assert.equal(opDate('2026-12-20', '2026-12-28', Date.UTC(2026, 11, 28, 9)), '2026-12-28');
});

test('Última descarga: se guarda y se lee igual; si está dañada, se ignora', () => {
  const env = load(), readLast = env.get('readLast');
  assert.equal(readLast(), null);
  const rows = Array.from({ length: 12 }, (_, i) => ({ t: `2026-10-${10 + i}`, p: 50000, w200: 0.7, rsi: 30, fng: i ? 10 : null, dd: 60 }));
  env.get('saveLast')({ rows, now: 49000, src: 'Binance', fng: 'live' }, 123);
  assert.deepEqual(json(readLast()), { rows, now: 49000, src: 'Binance', fng: 'live', at: 123 });
  const good = env.store.last;
  for (const bad of ['{', 'null', good.replace('"now":49000', '"now":0'), good.replace('"rsi":30', '"rsi":null'), good.replace('"at":123', '"at":"x"')]) {
    env.store.last = bad;
    assert.equal(readLast(), null, bad.slice(0, 40));
  }
});

test('Copia del registro: avisa si no hay ninguna o si faltan 4 operaciones o más', () => {
  const env = load(), status = l => json(env.get('backupStatus')(l)), save = env.get('saveBackup'), opKey = env.get('opKey');
  const op = i => ({ id: 'x' + i, d: `2026-11-0${i}`, type: 'buy', usd: 20, btc: 0.0004, res: 0 }), ops = n => Array.from({ length: n }, (_, i) => op(i + 1));
  assert.deepEqual(status([]), { d: null, n: 0, due: false });
  assert.deepEqual(status(ops(1)), { d: null, n: 1, due: true });
  save('2026-11-02', ops(2).map(opKey));
  assert.deepEqual(status(ops(2)), { d: '2026-11-02', n: 0, due: false });
  assert.deepEqual(status(ops(5)), { d: '2026-11-02', n: 3, due: false });
  assert.deepEqual(status(ops(6)), { d: '2026-11-02', n: 4, due: true });
  // Lo leído del CSV cuenta como la misma operación, aunque cambie el identificador
  assert.equal(status(env.get('parseCSV')(env.get('toCSV')(ops(2)))).n, 0);
  env.store.backup = '{mal';
  assert.equal(status(ops(1)).due, true);
});
