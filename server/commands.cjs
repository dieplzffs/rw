'use strict';
const C = require('../Colony/Web/sim.js').forMap(3);

// The renderer treats the local camp as -1. Swap IDs only at the network boundary.
function localId(seat, id) {
  const self = C.colonyId(seat);
  return id === self ? -1 : id === -1 ? self : id;
}
const scalar = v => v == null || typeof v === 'boolean' || Number.isSafeInteger(v) ||
  (typeof v === 'string' && v.length <= 100 && !Object.hasOwn(Object.prototype, v) && v !== 'prototype');
const record = v => v && typeof v === 'object' && !Array.isArray(v);
const list = (v, valid, max = 100) => Array.isArray(v) && v.length > 0 && v.length <= max && v.every(valid);
const position = p => Number.isInteger(p) && p >= 0 && p < C.W * C.H;
const direct = {
  // A method's first argument is checked before invoking the same engine as offline.
  answerStation: 'flag', assignStation: 'value', assignPatrol: 'person',
  cancelLayerOrder: 'tile', cancelReinstall: 'tile', deployGuardPlan: 'optionalPerson',
  lightSignal: 'none', orderAnimal: 'animal', orderGuard: 'seen', orderTactic: 'person',
  prioritizeFire: 'seen', prioritizeOrder: 'tile', prioritizePile: 'tile', prioritizeRescue: 'person',
  prisonerAction: 'value', recallGuardPost: 'person', recallJourney: 'none', recallPatrol: 'person',
  releaseGuard: 'none', removeGuardPost: 'person', renameStockpile: 'tile', sendFerryParcel: 'value',
  sendJourney: 'value', setBedOwner: 'tile', setBodyOrder: 'value', setCut: 'tile', setDoorHold: 'tile',
  setEquipmentOrder: 'person', setFoodHunt: 'flag', setGuardPlanAuto: 'flag', setGuardPost: 'person',
  setMealPolicy: 'tile', setOrder: 'tile', setRaidShelter: 'optionalTile', setRecovery: 'person',
  setSmelt: 'tile', startSettlement: 'none', unequip: 'person', queueReinstall: 'tile'
};
const methods = [...Object.keys(direct), 'editZone', 'factionAction', 'orderFieldWork', 'orderConstruction', 'orderMoveGroup',
  'pick', 'queuePlacement', 'redraw', 'setStockpileRules', 'chooseEvent'];

function execute(world, seat, method, args, host) {
  if (typeof method !== 'string' || !Array.isArray(args) || args.length > 4) return false;
  const [a, b, c] = args;
  if (method === 'clock') {
    if (!host || typeof a !== 'boolean' || !C.setSpeed(world, b)) return false;
    world.pause = a;
    return true;
  }
  if (!seat || seat.disbanded || !C.living(seat).length) return false;
  const id = C.colonyId(seat);
  const own = p => Number.isInteger(p) && seat.colonists.some(person => person.id === p);
  const seen = p => position(p) && !!C.vision(seat).visible[p];
  const tile = p => position(p) && (C.ownerOf(seat, p) === id || (seen(p) && C.ownerOf(seat, p) == null));
  const cells = xs => list(xs, tile, 4096);
  const issue = order => C.colonyCommand(world, id, order);
  const diplomacy = (target, action) => {
    if (!Number.isInteger(target) || target < 0 || !scalar(action)) return false;
    const remote = localId(seat, target);
    const other = C.colonies(world).find(g => C.colonyId(g) === remote);
    if (!other || !other.autoColony && ['unite', 'recruit'].includes(action)) return false;
    return issue({ kind: 'diplomacy', target: remote, action });
  };
  switch (method) {
    case 'focus':
      if (!scalar(a) || !Object.hasOwn(C.focusLabels, a)) return false;
      seat.focus = a;
      return true;
    case 'colonyCommand': {
      if (!record(a) || typeof a.kind !== 'string') return false;
      if (a.kind === 'place') return cells(a.cells) && scalar(a.type) && scalar(a.rotation) &&
        C.queuePlacement(seat, a.cells, a.type, a.rotation);
      if (a.kind === 'diplomacy') return diplomacy(a.target, a.action);
      if (a.kind === 'attack' || a.kind === 'stopAttack') {
        return list(a.people, own) && scalar(a.target) && scalar(a.targetType) && issue(a);
      }
      if (!Object.values(a).every(scalar)) return false;
      if ('person' in a && !own(a.person)) return false;
      if ('pos' in a && !(a.kind === 'move' ? position(a.pos) : tile(a.pos))) return false;
      return issue(a);
    }
    case 'factionAction': return diplomacy(a, b);
    case 'editZone': {
      if (!cells(a) || !record(b) || !['stockpile', 'field'].includes(b.type) ||
          !Number.isInteger(b.id) || typeof c !== 'boolean') return false;
      const zone = { type: b.type, id: b.id };
      return C.zoneCells(seat, zone).length && C.editZone(seat, a, zone, c);
    }
    case 'orderConstruction': return list(a, own) && tile(b) && seen(b) && scalar(c) && C.orderConstruction(seat,a,b,c);
    case 'orderFieldWork': return list(a, own) && tile(b) && seen(b) && scalar(c) && C.orderFieldWork(seat, a, b, c);
    case 'orderMoveGroup': return list(a, own) && position(b) && C.orderMoveGroup(seat, a, b, !!c);
    case 'queuePlacement': return cells(a) && scalar(b) && scalar(c) && C.queuePlacement(seat, a, b, c);
    case 'setStockpileRules': return tile(a) && (scalar(b) || list(b, scalar)) && scalar(c) && C.setStockpileRules(seat, a, b, c);
    case 'chooseEvent': return seat.event === b && C.chooseEvent(seat, a);
    case 'redraw':
    case 'pick': {
      const offer = seat.offers.find(o => JSON.stringify(o) === b);
      return !!offer && (method === 'redraw' ? C.redraw(seat, offer) : C.pick(seat, a, offer));
    }
  }
  if (!Object.hasOwn(direct, method) || !args.every(scalar)) return false;
  if (method === 'setGuardPost' && !seen(b) || method === 'queueReinstall' && !tile(b)) return false;
  if (method === 'setBedOwner' && b != null && !own(b)) return false;
  const valid = {
    person: own, optionalPerson: val => val == null || own(val),
    tile, optionalTile: val => val === null || tile(val), seen,
    animal: val => world.animals.some(animal => animal.id === val && seen(animal.pos)),
    flag: val => typeof val === 'boolean', none: () => !args.length, value: val => val != null
  };
  return valid[direct[method]](a) && C[method](seat, ...args);
}

module.exports = { execute, localId, methods };
