(() => {
  'use strict';
  const $ = id => document.getElementById('net-' + id);
  const dialog = document.getElementById('network');
  const get = (kind, key) => {
    try { return JSON.parse(window[kind].getItem(key)); } catch { return null; }
  };
  const set = (kind, key, value) => {
    try { window[kind].setItem(key, JSON.stringify(value)); } catch { /* Private browsing. */ }
  };
  const sessionKey = 'amber-network-session', savesKey = 'amber-network-games';
  const saves = () => get('localStorage', savesKey) ?? [];
  const invite = new URL(location.href).searchParams.get('room');
  const node = (tag, text, style) => {
    const item = document.createElement(tag);
    if (text != null) item.textContent = text;
    if (style) item.className = style;
    return item;
  };
  const button = (label, action) => {
    const control = node('button', label);
    control.onclick = action;
    return control;
  };
  function error(text = '') {
    $('error').textContent = text;
    $('error').hidden = !text;
  }

  window.AmberNetwork = function (hooks) {
    let socket, room, index, reconnect, seq = 0, joining = false, playing = false, forced = false;
    let session = get('sessionStorage', sessionKey);
    const pending = new Map();
    let campaign;
    let countdown;
    function ticket(key, lifetime = 0) {
      clearInterval(countdown);
      $('ticket').hidden = $('revoke').hidden = !key;
      $('issue').hidden = !!key;
      $('secret').textContent = key ?? '';
      if (!key) return;
      const end = Date.now() + lifetime;
      function update() {
        const left = Math.ceil((end - Date.now()) / 1000);
        if (left <= 0) return ticket(null);
        $('expires').textContent = 'Действует ещё ' + Math.floor(left / 60) + ' мин ' + left % 60 + ' с';
      }
      countdown = setInterval(update, 1000);
      update();
      $('ticket').scrollIntoView({ block: 'nearest' });
    }
    const online = () => socket?.readyState === WebSocket.OPEN;
    const clockOwner = () => index === 0;
    const send = (type, data) => {
      if (!online()) { error('Соединение прервано. Ожидаем сервер…'); return false; }
      socket.send(JSON.stringify({ type, ...data }));
      return true;
    };
    function command(method, args, onReply) {
      if (campaign?.result && method !== 'extend') {
        hooks.notice('Партия завершена. Итоги доступны в меню комнаты.');
        return false;
      }
      if (!playing || !online() || joining) { hooks.notice('Ждём подключения к серверу'); return false; }
      if (!send('command', { method, args, seq: ++seq })) return false;
      if (onReply) pending.set(seq, onReply);
      return true;
    }
    function remember(value) {
      session = value;
      set('sessionStorage', sessionKey, value);
    }
    function dismiss() {
      if (playing && !forced) { dialog.close(); return; }
      if (room && !playing) {
        if (room.phase === 'loading') return;
        send('leave');
      }
      remember(null);
      clearTimeout(reconnect);
      const old = socket;
      socket = room = null;
      old?.close();
      if (invite) history.replaceState(null, '', location.pathname);
      if (playing) location.replace(location.pathname);
      else dialog.close();
    }
    function paintList(rooms) {
      $('list').replaceChildren();
      if (!rooms.length) $('list').append(node('p', 'Свободных комнат пока нет. Создайте свою и пригласите друзей.'));
      for (const entry of rooms) {
        const used = entry.slots.filter(Boolean).length;
        const row = button(entry.name, () => join(entry.code));
        row.append(node('small', entry.code + ' · ' + used + '/' + entry.slots.length));
        row.disabled = used === entry.slots.length;
        $('list').append(row);
      }
    }
    function paint() {
      const waiting = !online() || joining;
      const lobby = room?.phase === 'lobby', host = index === 0;
      $('status').textContent = waiting ? 'Подключение…' : room ? 'Смешанная игра · 250 × 250' : 'Янтарная долина · в сети';
      $('title').textContent = room?.name || 'Сетевая игра';
      $('browser').hidden = !!room;
      $('game').hidden = $('actions').hidden = !room;
      $('export').hidden = !playing;
      $('issue').disabled = $('revoke').disabled = waiting;
      $('leave').textContent = lobby && host ? 'Закрыть лобби' : 'Выйти';
      $('close').hidden = !!room && !playing;
      $('close').disabled = !!room && forced;
      document.querySelectorAll('#net-browser button').forEach(b => { if (!b.closest('#net-list')) b.disabled = waiting; });
      const history = saves();
      $('restore').hidden = !history.length;
      $('restore').replaceChildren(...history.map(saved => {
        const resume = button((saved.finished ? 'Итоги · ' : 'Продолжить · ') + saved.title + ' · ' + saved.code, () => {
          session = saved;
          joining = send('resume', session);
          paint();
        });
        resume.disabled = waiting;
        return resume;
      }));
      if (!room) return;
      const final = campaign?.result;
      const names = ids => ids.map(i => room.slots[i].name).join(', ');
      $('finale').hidden = !final;
      $('extend').hidden = final?.reason !== 'technology' || !clockOwner();
      $('extend').disabled = waiting;
      $('goal').hidden = !!final;
      $('goal').textContent = campaign?.milestone ?
        'Свободная игра. Первыми открыли роботизированные цеха — ' + names(campaign.milestone.winners) + '.' :
        'Цель партии — первыми исследовать «Роботизированные цеха».';
      $('finish').hidden = !campaign || !!final;
      if (final) {
        $('outcome').textContent = { technology: 'Научная победа',
          lost: 'Лагеря игроков опустели', agreement: 'Партия завершена' }[final.reason];
        $('record').textContent = 'День ' + final.day + ' · ' + (final.reason === 'technology' ?
          (final.winners.length === 1 ? 'Победитель — ' : 'Победители — ') + names(final.winners) : final.reason === 'lost' ?
            'В лагерях игроков не осталось жителей.' : 'Все оставшиеся игроки решили завершить партию.');
      } else if (campaign) {
        const { votes, active } = campaign;
        const mine = votes.includes(index);
        $('voting').textContent = 'Завершить партию · ' + votes.length + ' из ' + active.length;
        $('ballot').textContent = 'Нужны голоса всех игроков с жителями, включая тех, кто сейчас вне игры. После этого останется только просмотр карты.' +
          (votes.length ? ' За завершение — ' + names(votes) + '.' : '');
        $('vote').textContent = mine ? 'Отозвать голос' : 'Голосовать за завершение';
        $('vote').disabled = waiting || !active.includes(index);
      }
      $('slots').replaceChildren();
      const humans = room.slots.filter(s => s && !s.bot);
      const bots = room.slots.filter(s => s?.bot);
      $('count').textContent = 'Игроки ' + humans.length + ' · Боты ' + bots.length;
      $('copy').hidden = !lobby;
      $('copy').textContent = 'Ссылка · ' + room.code;
      for (const [i, slot] of room.slots.entries()) {
        if (!slot && !lobby) continue;
        const row = node('li', null, !slot ? 'net-free' : i === index ? 'net-mine' : '');
        const flag = node('span', i + 1, 'net-banner');
        if (slot) flag.style.setProperty('--banner', slot.color);
        const info = node('div', null, 'net-player');
        row.append(flag, info);
        if (!slot) {
          info.textContent = 'Свободно';
          if (host) row.append(button('+ Бот', () => send('bot', { slot: i })));
        } else {
          const role = i === 0 ? 'Хозяин' : slot.bot ? 'Бот' : 'Игрок';
          info.append(node('b', slot.name), node('small', role + (i === index ? ' · Вы' : '')));
          const stats = final?.report.find(entry => entry.index === i);
          if (stats) {
            row.classList.add('net-report');
            row.append(node('span', stats.era, 'net-era'),
              node('small', 'Жителей · ' + stats.people + '     Открытий · ' + stats.discoveries));
          } else {
            const ok = slot.bot || (slot.connected && (!lobby || slot.ready));
            const out = campaign && !slot.bot && !campaign.active.includes(i);
            row.append(node('em', out ? 'Выбыл' : ok ? (lobby ? 'Готов' : 'В игре') : slot.connected ? 'Ожидание' : 'Нет связи', ok && !out ? 'ok' : ''));
          }
          if (lobby && host && i) {
            const remove = button('×', () => send('remove', { slot: i }));
            remove.setAttribute('aria-label', 'Убрать ' + slot.name);
            row.append(remove);
          }
        }
        $('slots').append(row);
      }
      const controller = room.slots[0];
      $('hint').textContent = lobby ?
        (room.canStart ? 'Все в сборе. Хозяин может начать игру.' :
          host ? 'Пригласите друзей или добавьте бота. Для старта нужны двое и готовность всех игроков.' :
            'У каждого участника свой лагерь. Подтвердите готовность к старту.') :
        'Паузу и скорость меняет только хозяин · ' + controller.name +
          (controller.connected ? '. Каждый управляет своим лагерем.' : '. Хозяин вне сети. Настройки времени сохраняются.');
      if (final) $('hint').textContent = final.reason === 'technology' ?
        'Ведущий может продолжить эту партию в свободном режиме. Победа сохранится.' :
        'Мир сохранён. Можно осмотреть карту или выйти из комнаты.';
      $('ready').textContent = final ? 'Карта' : lobby ? (host ? 'Начать игру' : room.slots[index].ready ? 'Не готов' : 'Готов') :
        playing ? 'В долину' : 'Создаём мир…';
      $('ready').disabled = waiting || (lobby ? host && !room.canStart : !playing);
      $('leave').disabled = room.phase === 'loading' && !forced;
    }
    function receive({ data }) {
      const msg = JSON.parse(data);
      switch (msg.type) {
        case 'list': paintList(msg.rooms); return;
        case 'ticket': ticket(msg.key, msg.lifetime); return;
        case 'joined':
          $('key').value = '';
          $('import').open = false;
          index = msg.index;
          remember({ code: msg.room.code, token: msg.token, title: msg.room.name });
          error();
          joining = false;
          room = msg.room;
          break;
        case 'room':
          room = msg.room;
          if (playing) hooks.roles();
          break;
        case 'left':
          if (msg.transferred) {
            set('localStorage', savesKey, saves().filter(s => s.token !== session?.token));
            set('sessionStorage', 'amber-moved', true);
          }
          room = null;
          remember(null);
          joining = false;
          $('log').replaceChildren();
          if (playing) { location.replace(location.pathname); return; }
          error('Вы вышли из комнаты');
          break;
        case 'expired':
          set('localStorage', savesKey, saves().filter(s => s.token !== session?.token));
          remember(null);
          joining = false;
          room = null;
          if (playing) { location.replace(location.pathname); return; }
          error('Место перенесено или срок подключения истёк.');
          break;
        case 'chat': {
          const line = node('p');
          line.append(node('b', msg.name + ' · '), document.createTextNode(msg.text));
          $('log').append(line);
          if ($('log').children.length > 50) $('log').firstChild.remove();
          $('log').scrollTop = $('log').scrollHeight;
          if (!dialog.open) hooks.notice(msg.name + ' · ' + msg.text);
          return;
        }
        case 'frame': {
          const prior = campaign;
          if (msg.campaign) campaign = msg.campaign;
          if (msg.first) {
            playing = true;
            forced = joining = false;
            if (invite) history.replaceState(null, '', location.pathname);
            dialog.close();
          }
          if (msg.first || !!prior?.result !== !!campaign?.result) {
            set('localStorage', savesKey, [{ ...session, finished: !!campaign?.result }, ...saves().filter(s => s.code !== session.code)]);
          }
          if (msg.campaign) paint();
          hooks.frame(msg, !!prior?.result && !campaign?.result);
          if (campaign?.result && (msg.first || !prior?.result)) {
            hooks.closePanels();
            if (!dialog.open) dialog.showModal();
            dialog.querySelector('.net-content').scrollTop = 0;
          } else if (prior?.result && !campaign?.result) {
            dialog.close();
            hooks.notice('Долина продолжает жить в свободном режиме');
          } else if (campaign?.votes.length && !prior?.votes.length && !dialog.open) {
            hooks.notice('Предложено завершить партию. Голосование в меню комнаты.');
          }
          return;
        }
        case 'ack': {
          const cb = pending.get(msg.seq);
          pending.delete(msg.seq);
          cb?.(msg.ok, msg.count);
          if (!msg.ok) hooks.notice('Приказ не выполнен. Проверьте цель и условия.');
          return;
        }
        case 'error':
          if (dialog.open) error(msg.reason);
          else hooks.notice(msg.reason);
          joining = false;
          break;
      }
      paint();
    }
    function connect() {
      if (socket && socket.readyState <= WebSocket.OPEN) return;
      clearTimeout(reconnect);
      const url = new URL('/ws', location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = socket = new WebSocket(url);
      ws.onopen = () => {
        if (ws !== socket) return;
        error();
        if (session) { joining = true; send('resume', session); }
        paint();
      };
      ws.onmessage = event => { if (ws === socket) receive(event); };
      ws.onclose = () => {
        if (ws !== socket) return;
        pending.clear();
        joining = false;
        forced = !!room;
        if (!dialog.open) dialog.showModal();
        error('Нет связи с сервером. Повторяем подключение…');
        paint();
        reconnect = setTimeout(connect, 2000);
      };
      paint();
    }
    function open() {
      if (!playing) hooks.pauseLocal();
      if (!dialog.open) dialog.showModal();
      error();
      paint();
      connect();
    }
    function request(type, extra) {
      const name = $('name').value.trim();
      if (!name) { error('Введите имя игрока'); $('name').focus(); return; }
      set('localStorage', 'amber-network-name', name);
      error();
      joining = send(type, { name, ...extra });
      paint();
    }
    function join(code) { request('join', { code }); }
    $('name').value = get('localStorage', 'amber-network-name') || '';
    $('code').value = invite ?? '';
    $('create').onsubmit = e => { e.preventDefault(); request('create', { title: $('room-name').value }); };
    $('join').onsubmit = e => { e.preventDefault(); join($('code').value.trim()); };
    $('claim').onsubmit = e => {
      e.preventDefault();
      error();
      joining = send('claim', { key: $('key').value });
      paint();
    };
    $('issue').onclick = () => send('transfer');
    $('revoke').onclick = () => send('transfer', { cancel: true });
    $('vote').onclick = () => command('finishVote', [!campaign.votes.includes(index)]);
    $('extend').onclick = () => command('extend', []);
    $('copy').onclick = async () => {
      const url = new URL(location.pathname, location.href);
      url.searchParams.set('room', room.code);
      try {
        await navigator.clipboard.writeText(url.href);
        $('copy').textContent = 'Скопировано';
      } catch { window.prompt('Ссылка на комнату', url.href); }
    };
    $('chat').onsubmit = e => {
      e.preventDefault();
      if (send('chat', { text: $('text').value })) $('text').value = '';
    };
    $('ready').onclick = () => {
      if (playing) dismiss();
      else if (index === 0) send('start');
      else send('ready', { ready: !room.slots[index].ready });
    };
    $('leave').onclick = () => { forced = true; dismiss(); };
    $('close').onclick = dismiss;
    dialog.oncancel = e => { e.preventDefault(); if (!room || playing && !forced) dismiss(); };
    if (invite && session?.code !== invite.toUpperCase()) session = null;
    if (session || invite) queueMicrotask(open);
    if (get('sessionStorage', 'amber-moved')) {
      set('sessionStorage', 'amber-moved', false);
      queueMicrotask(() => hooks.notice('Лагерь перенесён на другое устройство'));
    }
    return {
      get playing() { return playing; },
      get visible() { return dialog.open; },
      get title() { return room?.name; },
      get controlsTime() { return !playing || !campaign?.result && clockOwner(); },
      get finished() { return !!campaign?.result; },
      open, command,
      engine(base, methods) {
        const adapter = { ...base };
        for (const key of methods) adapter[key] = (state, ...args) => command(key, args);
        adapter.colonyCommand = (state, id, order) => command('colonyCommand', [order]);
        return adapter;
      }
    };
  };
})();
