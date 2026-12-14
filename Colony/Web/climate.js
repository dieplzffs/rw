(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined') module.exports = api;
  else root.ColonyClimate = api;
})(globalThis, function () {
  'use strict';
  const devices = {
    heater: { target: 20, min: 8, max: 26, direction: 1 },
    cooler: { target: 24, min: 16, max: 30, direction: -1 }
  };
  const isDevice = type => Object.hasOwn(devices, type);
  const settings = tile => ({ target: tile.thermostat?.target ?? devices[tile.type].target,
    enabled: tile.thermostat?.enabled ?? true });
  const round = n => Math.round(n * 10) / 10;

  // The valley's calendar starts at 06:00. Weather and the daily cycle need no random draws.
  function range(phase, winter, weather, chill) {
    const seasonal = phase <= winter ? 14 - phase : 12 + 10 * Math.sin((phase - winter) * Math.PI / winter);
    const mean = weather === 'cold' ? -9 * chill : weather === 'heat' ? 33 :
      seasonal + ({ storm: -5, wind: -4, rain: -3, fog: -2 }[weather] ?? 0);
    const spread = weather === 'heat' ? 7 : ['fog', 'rain', 'storm'].includes(weather) ? 3 : 5;
    return { low: Math.round(mean - spread), high: Math.round(mean + spread) };
  }
  function outside({ low, high }, fraction) {
    return round(low + (high - low) * (.5 + .5 * Math.cos((fraction - .375) * Math.PI * 2)));
  }

  // Discover rooms on demand. One flood per visited room, shared by all its occupants and appliances.
  function survey(s, outdoor, enclosed, covered, neighbors, sealsRoom) {
    const rooms = new Map();
    function roomAt(pos) {
      if (!enclosed[pos]) return null;
      if (rooms.has(pos)) return rooms.get(pos);
      const room = { area: 0, gaps: 0, draft: false, devices: [], stoves: 0, doors: new Set(), anchor: pos };
      const queue = [pos];
      rooms.set(pos, room);
      for (let i = 0; i < queue.length; i++) {
        const cell = queue[i], tile = s.tiles[cell];
        room.anchor = Math.min(room.anchor, cell);
        if (!covered[cell]) room.gaps++;
        if (isDevice(tile.type)) room.devices.push(cell);
        if (tile.type === 'stove' && covered[cell]) room.stoves++;
        for (const next of neighbors(cell)) {
          if (enclosed[next]) {
            if (!rooms.has(next)) { rooms.set(next, room); queue.push(next); }
          } else if (s.tiles[next].type === 'door' && s.tiles[next].doorOpen) {
            if (neighbors(next).some(n => !covered[n] && !enclosed[n] && !sealsRoom(s.tiles[n]))) room.draft = true;
            else room.doors.add(next);
          }
        }
      }
      room.area = queue.length;
      room.cells = queue;
      room.devices.sort((a,b) => a - b);
      room.coolingLimit = Infinity;
      for (const cell of room.devices) {
        const tile = s.tiles[cell];
        if (tile.type === 'cooler' && settings(tile).enabled) room.coolingLimit = Math.min(room.coolingLimit, settings(tile).target);
      }
      const retained = room.gaps ? .2 : room.draft ? (s.weather === 'wind' ? .12 : .42) : 1;
      const stove = Math.min(1, room.stoves * 12 / room.area);
      room.passive = outdoor + (18 - outdoor) * .22 * retained +
        Math.max(0, 18 - outdoor) * .78 * retained * stove;
      // Appliances store the last shared reading. Merging rooms mixes their air.
      const memory = room.devices.map(cell => s.tiles[cell].air).filter(Number.isFinite);
      if (!memory.length && Number.isFinite(s.roomAir?.[room.anchor])) memory.push(s.roomAir[room.anchor]);
      room.temperature = !room.gaps && memory.length ? round(memory.reduce((a,b) => a + b) / memory.length) : round(room.passive);
      return room;
    }
    const read = pos => !covered[pos] ? outdoor : roomAt(pos)?.temperature ?? round(outdoor + (18 - outdoor) * .1);
    const adjacentRooms = door => new Set(neighbors(door).map(roomAt).filter(room => room && !room.gaps));
    return { outdoor, covered, roomAt, read, adjacentRooms };
  }

  function regulate(s, positions, air, drawPower) {
    const rooms = new Set();
    for (const pos of positions) {
      const room = air.roomAt(pos);
      if (!room || room.gaps) {
        delete s.tiles[pos].air;
        delete s.tiles[pos].running;
        continue;
      }
      rooms.add(room);
    }
    for (const pos of Object.keys(s.roomAir ?? {})) {
      const room = air.roomAt(+pos);
      if (room && !room.gaps) rooms.add(room);
    }
    // Visit only connected rooms with a heat source or stored air. Each
    // doorway exchanges heat from the same pre-tick temperatures, once.
    const doors = new Set(), energy = new Map();
    for (const room of rooms) {
      for (const door of room.doors) {
        if (doors.has(door)) continue;
        doors.add(door);
        const adjacent = [...air.adjacentRooms(door)];
        for (const other of adjacent) rooms.add(other);
        for (let i = 0; i < adjacent.length; i++) for (let j = 0; j < i; j++) {
          const a = adjacent[i], b = adjacent[j];
          const volume = Math.min(a.area / a.doors.size, b.area / b.doors.size);
          const amount = (b.temperature - a.temperature) * volume * .28 / (adjacent.length - 1);
          energy.set(a, (energy.get(a) ?? 0) + amount);
          energy.set(b, (energy.get(b) ?? 0) - amount);
        }
      }
    }
    delete s.roomAir;
    for (const room of rooms) {
      const loss = room.draft ? (s.weather === 'wind' ? .72 : .42) : .08;
      const mixed = room.temperature + (energy.get(room) ?? 0) / room.area;
      let temp = mixed + (room.passive - mixed) * loss;
      const capacity = Math.min(5, 48 / room.area);
      for (const cell of room.devices) {
        const tile = s.tiles[cell], { direction } = devices[tile.type], { enabled, target } = settings(tile);
        // If setpoints overlap, stop heating at the cooling threshold.
        const goal = direction > 0 ? Math.min(target, room.coolingLimit) : target;
        delete tile.running;
        if (!enabled || (goal - temp) * direction < .05) continue;
        if (!(tile.paidUntil > s.tick)) {
          if (!drawPower(cell)) continue;
          tile.paidUntil = s.tick + 8;
        }
        temp += direction * Math.min(capacity, Math.abs(goal - temp));
        tile.running = true;
      }
      room.temperature = round(temp);
      if (!room.devices.length && (energy.has(room) || Math.abs(room.temperature - room.passive) > .65)) {
        (s.roomAir ??= {})[room.anchor] = room.temperature;
      }
      for (const cell of room.devices) s.tiles[cell].air = room.temperature;
    }
  }
  return { isDevice, devices, settings, range, outside, survey, regulate };
});
