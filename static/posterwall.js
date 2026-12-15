/* 海报墙播放模式（盲盒页 + 管理页共用，原创实现）
   队列铺成大小不一的封面墙，可按住上下左右无限拖动（无边框壁画）；
   点一格选中、大卡就地放大在那一格并跟着墙移动，再点播放从这首开始。
   性能：整面墙是单个图层平移，格子只在跨块时换歌，拖动每帧只动两个 transform。
   宿主通过 adapter 提供：songs / getState() / play(i) / toggle() / seek(frac) / next() / prev()
   songs[i]: {title, singer, song, cover, seq, author, time}
   getState(): {index, playing, currentTime, duration, lyric, nextLyric} */
(function () {
  'use strict';
  /* 一块 6×4 的拼贴模板（x,y,w,h 以格为单位），整面墙由它无限平铺 */
  var PATTERN = [
    [0,0,2,2],[2,0,1,1],[3,0,2,1],[5,0,1,2],
    [2,1,1,1],[3,1,1,1],[4,1,1,1],
    [0,2,1,1],[1,2,1,2],[2,2,2,2],[4,2,2,1],
    [0,3,1,1],[4,3,1,1],[5,3,1,1]
  ];
  var COLS = 6, ROWS = 4, GAP = 5;

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fmt(t) {
    if (!isFinite(t) || t < 0) t = 0;
    var m = Math.floor(t / 60), s = Math.floor(t % 60);
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function mod(n, m) { return ((n % m) + m) % m; }

  var cur = null;

  function open(adapter) {
    if (cur) cur.close();
    var songs = adapter.songs || [];
    if (!songs.length) return null;

    var root = document.createElement('div');
    root.className = 'pw-overlay';
    root.innerHTML =
      '<div class="pw-wall"></div><div class="pw-shade"></div>' +
      '<div class="pw-top"><button class="pw-back" title="返回">←</button>' +
      '<div><div class="pw-tt">播放队列</div><div class="pw-ts"></div></div></div>' +
      '<div class="pw-card">' +
        '<span class="pw-badge idle"><span class="pw-eq"><i></i><i></i><i></i></span><span class="pw-badge-t">已选中</span></span>' +
        '<div class="pw-title"></div><div class="pw-artist"></div><div class="pw-meta"></div>' +
        '<div class="pw-lyric"><div class="cur"></div><div class="nxt"></div></div>' +
        '<div class="pw-ctrl">' +
          '<button class="pw-play" title="播放/暂停">▶</button>' +
          '<div class="pw-prog"><input type="range" min="0" max="1000" value="0">' +
          '<div class="pw-times"><span class="pw-t0">00:00</span><span class="pw-t1">00:00</span></div></div>' +
          '<button class="pw-round pw-next" title="下一首">⏭</button>' +
        '</div></div>' +
      '<div class="pw-hint">按住拖动 · 点封面选中 · 再点播放</div>' +
      '<div class="pw-fabs">' +
        '<button class="pw-fab loc" title="回到正在播放">◎</button>' +
        '<button class="pw-fab list" title="播放队列">☰</button></div>' +
      '<div class="pw-queue"><div class="pw-qhead"><h3>播放队列 · ' + songs.length + ' 首</h3>' +
      '<button class="pw-qclose" title="收起队列">✕</button></div><div class="pw-qlist"></div></div>';
    document.body.appendChild(root);
    document.body.style.overflow = 'hidden';

    var wall = root.querySelector('.pw-wall');
    var els = {
      sub: root.querySelector('.pw-ts'), badge: root.querySelector('.pw-badge'),
      badgeT: root.querySelector('.pw-badge-t'), title: root.querySelector('.pw-title'),
      artist: root.querySelector('.pw-artist'), meta: root.querySelector('.pw-meta'),
      lyric: root.querySelector('.pw-lyric .cur'), lyricN: root.querySelector('.pw-lyric .nxt'),
      play: root.querySelector('.pw-play'), range: root.querySelector('.pw-prog input'),
      t0: root.querySelector('.pw-t0'), t1: root.querySelector('.pw-t1'),
      queue: root.querySelector('.pw-queue'), qlist: root.querySelector('.pw-qlist'),
      card: root.querySelector('.pw-card')
    };

    wall.appendChild(els.card);  // 大卡嵌进墙面图层，随墙一起平移
    var st0 = adapter.getState() || {};
    var selected = (st0.index >= 0 && st0.index < songs.length) ? st0.index : 0;
    var playingIdx = st0.index;
    var cam = { x: 0, y: 0 };
    var unit = 120, bw = 720, bh = 480, tiles = [];
    var baseBx = null, baseBy = null;   // 当前格子池对应的世界块坐标
    var raf = 0, timer = 0, spring = null;
    var lastIndex = st0.index, scrubbing = false;
    var anchor = null;                  // 大卡锚定的世界坐标，固定不动（除非重新选歌/定位）
    var follow = true;                  // 切歌跟随；手动拖过墙暂停，点 ◎ 恢复
    var drag = null, vel = { x: 0, y: 0 };

    function songAt(bx, by, pi) {
      return mod(by * PATTERN.length + bx * 5 + pi, songs.length);
    }

    function buildTiles() {
      unit = Math.max(104, Math.min(176, Math.round(Math.min(innerWidth, innerHeight) / 4.1)));
      bw = COLS * unit; bh = ROWS * unit;
      var nx = Math.ceil(innerWidth / bw) + 1, ny = Math.ceil(innerHeight / bh) + 1;
      wall.innerHTML = ''; tiles = []; baseBx = baseBy = null;
      wall.appendChild(els.card);  // 重建格子后把大卡放回墙面图层
      for (var j = 0; j < ny; j++) for (var i = 0; i < nx; i++)
        for (var pi = 0; pi < PATTERN.length; pi++) {
          var p = PATTERN[pi];
          var d = document.createElement('div');
          d.className = 'pw-tile';
          d.innerHTML = '<img alt="" draggable="false" decoding="async">';
          /* 平面坐标一次定死，拖动时只平移整个 wall 图层 */
          d.style.transform = 'translate3d(' + (i * bw + p[0] * unit) + 'px,' +
            (j * bh + p[1] * unit) + 'px,0)';
          d.style.width = (p[2] * unit - GAP) + 'px';
          d.style.height = (p[3] * unit - GAP) + 'px';
          wall.appendChild(d);
          tiles.push({ el: d, img: d.firstChild, i: i, j: j, pi: pi, song: -1,
            pcx: i * bw + (p[0] + p[2] / 2) * unit,
            pcy: j * bh + (p[1] + p[3] / 2) * unit });
        }
    }

    function refreshTileStates() {
      for (var k = 0; k < tiles.length; k++) {
        var t = tiles[k];
        t.el.classList.toggle('sel', t.song === selected);
        t.el.classList.toggle('playing', t.song === playingIdx);
      }
    }

    /* 跨块时才给格子换歌（拖动中绝大多数帧不走这里） */
    function assignSongs(bx0, by0) {
      baseBx = bx0; baseBy = by0;
      for (var k = 0; k < tiles.length; k++) {
        var t = tiles[k];
        var si = songAt(bx0 + t.i, by0 + t.j, t.pi);
        if (si === t.song) continue;
        t.song = si;
        var cover = songs[si].cover || '';
        if (cover) { t.img.src = cover; t.img.style.display = ''; }
        else { t.img.removeAttribute('src'); t.img.style.display = 'none'; }
        if (!cover && !t.el.querySelector('.pw-noimg')) {
          var n = document.createElement('div');
          n.className = 'pw-noimg'; n.textContent = '♪';
          t.el.appendChild(n);
        }
      }
      refreshTileStates();
    }

    /* 每帧只动 wall + card 两个 transform */
    function render() {
      var bx0 = Math.floor(cam.x / bw), by0 = Math.floor(cam.y / bh);
      if (bx0 !== baseBx || by0 !== baseBy) assignSongs(bx0, by0);
      wall.style.transform = 'translate3d(' + Math.round(-(cam.x - bx0 * bw)) + 'px,' +
        Math.round(-(cam.y - by0 * bh)) + 'px,0)';
      if (anchor) {
        var key = anchor.x + ',' + anchor.y + ',' + bx0 + ',' + by0;
        if (key !== render._ck) {
          render._ck = key;
          els.card.style.transform =
            'translate3d(' + Math.round(anchor.x - bx0 * bw) + 'px,' +
            Math.round(anchor.y - by0 * bh) + 'px,0) translate(-50%,-50%)';
        }
      }
    }

    var spring = null;  // {x,y,vx,vy} 临界阻尼弹簧目标
    function flyTo(x, y) {
      spring = { x: x, y: y,
                 vx: spring ? spring.vx : vel.x, vy: spring ? spring.vy : vel.y };
      vel.x = vel.y = 0;
    }
    /* 离屏幕中心最近的一格该歌曲，返回世界坐标 */
    function nearestTileWorld(idx) {
      render();
      var offX = cam.x - baseBx * bw, offY = cam.y - baseBy * bh;
      var best = null, bd = 1e18;
      for (var k = 0; k < tiles.length; k++) {
        var t = tiles[k];
        if (t.song !== idx) continue;
        var sx = t.pcx - offX, sy = t.pcy - offY;
        var d = Math.pow(sx - innerWidth / 2, 2) + Math.pow(sy - innerHeight / 2, 2);
        if (d < bd) { bd = d; best = { x: cam.x + sx, y: cam.y + sy }; }
      }
      return best;
    }
    function locate(idx, dur) {
      var a = nearestTileWorld(idx);
      if (!a) return;
      anchor = a;
      flyTo(a.x - innerWidth / 2, a.y - innerHeight / 2);
      render();
    }

    function paintCard() {
      var st = adapter.getState() || {};
      var s = songs[selected] || {};
      var isPlayingSong = st.index === selected;
      if (paintCard._sel !== selected) {
        paintCard._sel = selected;
        els.card.style.backgroundImage = s.cover
          ? 'linear-gradient(165deg,rgba(20,28,48,.82),rgba(14,20,38,.9)),url("' + s.cover + '")'
          : '';
        els.card.style.backgroundSize = 'cover';
        els.card.style.backgroundPosition = 'center';
      }
      els.title.textContent = s.title || '未命名';
      els.artist.textContent = s.singer
        ? s.singer + (s.song ? '《' + s.song + '》' : '') : (s.song || '');
      var meta = [];
      if (s.author) meta.push('来自 ' + s.author);
      if (s.time) meta.push('上传于 ' + s.time);
      if (s.seq) meta.push('第 ' + s.seq + ' 首作品');
      els.meta.textContent = meta.join(' · ');
      els.badge.className = 'pw-badge' + (isPlayingSong && st.playing ? ' playing'
        : isPlayingSong ? '' : ' idle');
      els.badgeT.textContent = isPlayingSong
        ? '正在播放 · ' + String(selected + 1).padStart(2, '0')
        : '已选中 · ' + String(selected + 1).padStart(2, '0') + ' / ' + songs.length;
      els.sub.textContent = songs.length + ' 首' + (st.index >= 0
        ? ' · 正在播放第 ' + (st.index + 1) + ' 首' : ' · 点封面选歌');
      els.play.textContent = (isPlayingSong && st.playing) ? '⏸' : '▶';
      if (isPlayingSong) {
        els.lyric.textContent = st.lyric || '♪';
        els.lyricN.textContent = st.nextLyric || '';
        if (!scrubbing && st.duration > 0) {
          var p = Math.min(1, (st.currentTime || 0) / st.duration);
          els.range.value = Math.round(p * 1000);
          els.range.style.setProperty('--p', (p * 100) + '%');
        }
        els.t0.textContent = fmt(st.currentTime);
        els.t1.textContent = fmt(st.duration);
      } else {
        els.lyric.textContent = '点播放从这首开始';
        els.lyricN.textContent = '';
        if (!scrubbing) { els.range.value = 0; els.range.style.setProperty('--p', '0%'); }
        els.t0.textContent = '00:00'; els.t1.textContent = '00:00';
      }
    }
    function paintQueue() {
      var rows = els.qlist.children;
      for (var i = 0; i < rows.length; i++)
        rows[i].classList.toggle('on', i === playingIdx);
    }

    els.qlist.innerHTML = songs.slice(0, 300).map(function (s, i) {
      return '<div class="pw-qrow" data-i="' + i + '">' +
        (s.cover ? '<img src="' + esc(s.cover) + '" alt="" loading="lazy">' : '<img alt="">') +
        '<div style="min-width:0"><div class="qt">' + esc(s.title) + '</div>' +
        '<div class="qs">' + esc(s.singer || s.song || '') + '</div></div>' +
        '<span class="qn">' + (i + 1) + '</span></div>';
    }).join('') + (songs.length > 300
      ? '<div class="pw-qrow"><div class="qs">…共 ' + songs.length + ' 首，队列只显示前 300 首，拖动海报墙选后面的歌</div></div>' : '');
    els.qlist.addEventListener('click', function (e) {
      var row = e.target.closest('.pw-qrow'); if (!row) return;
      selected = +row.dataset.i;
      follow = true;
      adapter.play(selected);
      els.queue.classList.remove('show');
      locate(selected);
      refreshTileStates(); paintCard();
    });

    /* 拖动：整屏可拖（含大卡上），按钮/进度条/队列除外 */
    root.addEventListener('pointerdown', function (e) {
      if (e.target.closest('button, input, .pw-queue')) {
        if (els.queue.classList.contains('show') && !e.target.closest('.pw-queue, .pw-fab.list'))
          els.queue.classList.remove('show');
        return;
      }
      if (els.queue.classList.contains('show')) els.queue.classList.remove('show');
      drag = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y,
               t: performance.now(), moved: 0, id: e.pointerId,
               samples: [{t: performance.now(), x: e.clientX, y: e.clientY}] };
      vel.x = vel.y = 0; spring = null;
      try { root.setPointerCapture(e.pointerId); } catch (err) {}
      root.classList.add('pw-dragging');
    });
    root.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
      var nx = drag.cx - dx, ny = drag.cy - dy, now = performance.now();
      drag.samples.push({t: now, x: e.clientX, y: e.clientY});
      while (drag.samples.length > 2 && now - drag.samples[0].t > 60) drag.samples.shift();
      cam.x = nx; cam.y = ny; drag.t = now;
      if (drag.moved > 7) follow = false;
      render();
    });
    function endDrag(e) {
      if (!drag || e.pointerId !== drag.id) return;
      root.classList.remove('pw-dragging');
      var wasClick = drag.moved < 7;
      var sm = drag.samples, now2 = performance.now();
      if (sm.length > 1 && now2 - sm[sm.length - 1].t < 80) {
        var a = sm[0], b = sm[sm.length - 1], dt2 = Math.max(16, b.t - a.t);
        vel.x = -(b.x - a.x) / dt2 * 1000;
        vel.y = -(b.y - a.y) / dt2 * 1000;
        var sp = Math.hypot(vel.x, vel.y);
        if (sp > 2600) { vel.x *= 2600 / sp; vel.y *= 2600 / sp; }
        if (sp < 30) vel.x = vel.y = 0;
      } else vel.x = vel.y = 0;
      drag = null;
      if (wasClick) {
        vel.x = vel.y = 0;
        var el = document.elementFromPoint ? document.elementFromPoint(e.clientX, e.clientY) : null;
        var tile = el && el.closest ? el.closest('.pw-tile') : null;
        if (tile) {
          var t = null;
          for (var k = 0; k < tiles.length; k++) if (tiles[k].el === tile) { t = tiles[k]; break; }
          if (t && t.song >= 0) {
            if (t.song === selected) {
              var st = adapter.getState() || {};
              if (st.index === selected) adapter.toggle();
              else { follow = true; adapter.play(selected); }
            } else {
              selected = t.song;
              /* 大卡就地锚在这一格的世界坐标，之后固定随墙移动 */
              anchor = { x: cam.x + (t.pcx - (cam.x - baseBx * bw)),
                         y: cam.y + (t.pcy - (cam.y - baseBy * bh)) };
              refreshTileStates();
            }
            paintCard(); render();
          }
        }
      }
    }
    root.addEventListener('pointerup', endDrag);
    root.addEventListener('pointercancel', function (e) {
      if (drag && e.pointerId === drag.id) {
        drag = null; vel.x = vel.y = 0;
        root.classList.remove('pw-dragging');
      }
    });
    root.addEventListener('wheel', function (e) {
      if (e.target.closest('.pw-queue')) return;
      e.preventDefault(); spring = null; follow = false; vel.x = vel.y = 0;
      cam.x += e.deltaX; cam.y += e.deltaY; render();
    }, { passive: false });

    els.play.addEventListener('click', function () {
      var st = adapter.getState() || {};
      if (st.index === selected) adapter.toggle();
      else { follow = true; adapter.play(selected); }
      setTimeout(paintCard, 60);
    });
    root.querySelector('.pw-next').addEventListener('click', function () {
      if (adapter.next) adapter.next();
      setTimeout(paintCard, 60);
    });
    els.range.addEventListener('input', function () {
      scrubbing = true;
      els.range.style.setProperty('--p', (els.range.value / 10) + '%');
    });
    els.range.addEventListener('change', function () {
      scrubbing = false;
      var st = adapter.getState() || {};
      if (st.index === selected && adapter.seek) adapter.seek(els.range.value / 1000);
    });
    root.querySelector('.pw-back').addEventListener('click', close);
    root.querySelector('.pw-fab.loc').addEventListener('click', function () {
      var st = adapter.getState() || {};
      follow = true; spring = null; vel.x = vel.y = 0; drag = null;
      if (st.index >= 0) { selected = st.index; playingIdx = st.index; }
      locate(selected); refreshTileStates(); paintCard(); paintQueue();
    });
    root.querySelector('.pw-qclose').addEventListener('click', function () {
      els.queue.classList.remove('show');
    });
    root.querySelector('.pw-fab.list').addEventListener('click', function () {
      els.queue.classList.toggle('show');
    });
    function onKey(e) {
      if (e.key === 'Escape') {
        if (els.queue.classList.contains('show')) els.queue.classList.remove('show');
        else close();
      }
      if (e.key === ' ') { e.preventDefault(); els.play.click(); }
    }
    document.addEventListener('keydown', onKey);
    function onResize() { buildTiles(); render(); }
    addEventListener('resize', onResize);

    var lastT = performance.now();
    function loop() {
      raf = requestAnimationFrame(loop);
      var now = performance.now();
      var dt = Math.min(.25, Math.max(0, (now - lastT) / 1000));
      lastT = now;
      if (spring) {
        /* 临界阻尼弹簧解析解 ω=13：约 0.45s 到位，不回弹、不漂移 */
        var w = 13, k = Math.exp(-w * dt);
        var ox = cam.x - spring.x, oy = cam.y - spring.y;
        var bx = spring.vx + w * ox, by = spring.vy + w * oy;
        cam.x = spring.x + (ox + bx * dt) * k;
        cam.y = spring.y + (oy + by * dt) * k;
        spring.vx = (spring.vx - w * bx * dt) * k;
        spring.vy = (spring.vy - w * by * dt) * k;
        if (Math.abs(cam.x - spring.x) < .3 && Math.abs(cam.y - spring.y) < .3 &&
            Math.hypot(spring.vx, spring.vy) < 4) {
          cam.x = spring.x; cam.y = spring.y; spring = null;
        }
        render();
      } else if (!drag && (vel.x || vel.y)) {
        /* 惯性：速度 e^(-4.2t) 衰减，低于 8px/s 停（同 myMusic） */
        var sp = Math.hypot(vel.x, vel.y);
        if (sp < 8) { vel.x = vel.y = 0; return; }
        var hh = Math.min(dt, Math.log(sp / 8) / 4.2);
        var kk = Math.exp(-4.2 * hh), travel = (1 - kk) / 4.2;
        cam.x += vel.x * travel; cam.y += vel.y * travel;
        vel.x *= kk; vel.y *= kk;
        render();
      }
    }
    timer = setInterval(function () {
      var st = adapter.getState() || {};
      if (st.index !== lastIndex) {
        lastIndex = st.index;
        playingIdx = st.index;
        if (st.index >= 0) {
          selected = st.index;
          /* 跟随开：镜头飞到新歌；关：大卡锚点纹丝不动，只换内容，绝不漂移错位 */
          if (follow) locate(selected, 800);
          refreshTileStates(); paintQueue();
        }
      }
      paintCard();
    }, 300);

    function close() {
      cancelAnimationFrame(raf); clearInterval(timer);
      document.removeEventListener('keydown', onKey);
      removeEventListener('resize', onResize);
      root.remove();
      document.body.style.overflow = '';
      if (cur === inst) cur = null;
    }
    var inst = { close: close };
    cur = inst;

    buildTiles();
    cam.x = -innerWidth / 2; cam.y = -innerHeight / 2;
    render(); paintCard(); paintQueue();
    locate(selected, 1);
    loop();
    return inst;
  }

  window.PosterWall = { open: open };
})();
