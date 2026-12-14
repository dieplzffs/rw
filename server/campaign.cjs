'use strict';
const C = require('../Colony/Web/sim.js').forMap(3);

// Match results live outside world.result. The latter is the offline
// expedition archive and deliberately removes fog when displaying a replay.
function campaign(world, seats, saved = {}) {
  const camps = [world, ...world.valley.groups];
  const index = camp => C.colonyId(camp) + 1;
  const alive = camp => !camp.disbanded && camp.colonists.some(c => !c.dead);
  const humans = () => camps.filter(c => !seats[index(c)].bot && alive(c)).map(index);
  let status = { active: humans(), votes: [], result: saved.result, milestone: saved.milestone };
  function finish(reason, winners = []) {
    const report = camps.map(c => ({
      index: index(c), people: c.disbanded ? 0 : C.living(c).length,
      era: C.eras[C.eraIndex(c)], discoveries: c.research?.completed?.length ?? 0
    }));
    world.pause = true;
    const result = { reason, winners, day: C.day(world), tick: world.tick, report };
    status = { ...status, votes: [], result };
  }
  function update() {
    if (status.result) return;
    const active = humans();
    if (active.length !== status.active.length || active.some((id, i) => status.active[i] !== id)) {
      status = { ...status, active, votes: [] };
    }
    if (!active.length) return finish('lost');
    if (!status.milestone) {
      // Check after all camps have worked. Same-tick discoveries share first place.
      const winners = camps.filter(c => alive(c) && c.research?.completed?.includes('robotics')).map(index);
      if (winners.length) finish('technology', winners);
    }
  }
  function vote(id, yes) {
    if (status.result || typeof yes !== 'boolean' || !status.active.includes(id)) return false;
    const votes = new Set(status.votes);
    if (yes) votes.add(id);
    else votes.delete(id);
    status = { ...status, votes: [...votes] };
    if (votes.size === status.active.length) finish('agreement');
    return true;
  }
  function disconnect(id) {
    if (status.votes.includes(id)) vote(id, false);
  }
  function extend(controller) {
    if (!controller || status.result?.reason !== 'technology') return false;
    status = { ...status, milestone: status.result, result: null };
    world.pause = false;
    return true;
  }
  update();
  return {
    get status() { return status; },
    save: () => ({ result: status.result, milestone: status.milestone }),
    update, vote, disconnect, extend
  };
}
module.exports = { campaign };
