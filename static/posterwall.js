/* 海报墙播放模式（盲盒页 + 管理页共用，原创实现）
   队列铺成大小不一的封面墙，可按住上下左右无限拖动（无边框壁画）；
   点一格选中并在中央大卡放大，再点播放从这首开始；切歌时镜头跟到新歌。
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

  var cur = null;  // 当前打开的海报墙实例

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

    var st0 = adapter.getState() || {};
    var selected = (st0.index >= 0 && st0.index < songs.length) ? st0.index : 0;
    var cam = { x: 0, y: 0 };          // 镜头在墙面世界坐标中的位置
    var unit = 120, tiles = [], raf = 0, timer = 0;
    var anim = null;                    // 镜头动画 {x0,y0,x1,y1,t0,dur}
    var lastIndex = st0.index, scrubbing = false;
    var anchor = null;   // 大卡锚定的世界坐标（跟着墙移动，不固定在屏幕中间）
    var follow = true;   // 切歌镜头跟随；手动拖过墙就暂停，点 ◎ 恢复

    /* 某块某格放哪首歌：随块坐标错开，整面墙不整齐重复 */
    function songAt(bx, by, pi) {
      return mod(by * PATTERN.length + bx * 5 + pi, songs.length);
    }

    function buildTiles() {
      unit = Math.max(86, Math.min(168, Math.round(Math.min(innerWidth, innerHeight) / 5.2)));
      var bw = COLS * unit, bh = ROWS * unit;
      var nx = Math.ceil(innerWidth / bw) + 1, ny = Math.ceil(innerHeight / bh) + 1;
      wall.innerHTML = ''; tiles = [];
      for (var j = 0; j < ny; j++) for (var i = 0; i < nx; i++)
        for (var pi = 0; pi < PATTERN.length; pi++) {
          var d = document.createElement('div');
          d.className = 'pw-tile';
          d.innerHTML = '<img alt="" draggable="false" decoding="async">';
          wall.appendChild(d);
          tiles.push({ el: d, img: d.firstChild, i: i, j: j, pi: pi, song: -1 });
        }
    }

    function render() {
      var bw = COLS * unit, bh = ROWS * unit;
      var bx0 = Math.floor(cam.x / bw), by0 = Math.floor(cam.y / bh);
      var playing = (adapter.getState() || {}).index;
      for (var k = 0; k < tiles.length; k++) {
        var t = tiles[k], bx = bx0 + t.i, by = by0 + t.j, p = PATTERN[t.pi];
        var x = bx * bw + p[0] * unit - cam.x, y = by * bh + p[1] * unit - cam.y;
        t.el.style.transform = 'translate(' + x + 'px,' + y + 'px)';
        t.el.style.width = (p[2] * unit - GAP) + 'px';
        t.el.style.height = (p[3] * unit - GAP) + 'px';
        t.cx = x + p[2] * unit / 2; t.cy = y + p[3] * unit / 2;
        var si = songAt(bx, by, t.pi);
        if (si !== t.song) {
          t.song = si;
          var cover = songs[si].cover || '';
          if (cover) { t.img.src = cover; t.img.style.display = ''; }
          else { t.img.removeAttribute('src'); t.img.style.display = 'none'; }
          t.el.classList.toggle('pw-noimg-wrap', !cover);
          if (!cover && !t.el.querySelector('.pw-noimg')) {
            var n = document.createElement('div'); n.className = 'pw-noimg'; n.textContent = '♪';
            t.el.appendChild(n);
          }
        }
        t.el.classList.toggle('sel', si === selected);
        t.el.classList.toggle('playing', si === playing);
      }
      if (anchor) els.card.style.transform =
        'translate(' + (anchor.x - cam.x) + 'px,' + (anchor.y - cam.y) + 'px) translate(-50%,-50%)';
    }

    function flyTo(x, y, dur) {
      anim = { x0: cam.x, y0: cam.y, x1: x, y1: y, t0: performance.now(), dur: dur || 650 };
    }
    /* 离某个屏幕点最近的一格该歌曲（世界坐标） */
    function nearestTile(idx, sx, sy) {
      render();
      var best = null, bd = 1e18;
      tiles.forEach(function (t) {
        if (t.song !== idx) return;
        var d = Math.pow(t.cx - sx, 2) + Math.pow(t.cy - sy, 2);
        if (d < bd) { bd = d; best = t; }
      });
      return best ? {x: cam.x + best.cx, y: cam.y + best.cy} : null;
    }
    /* 把大卡锚到离中心最近的一格该歌曲处，镜头飞过去 */
    function locate(idx, dur) {
      var a = nearestTile(idx, innerWidth / 2, innerHeight / 2);
      if (!a) return;
      anchor = a;
      flyTo(a.x - innerWidth / 2, a.y - innerHeight / 2, dur);
      render();
    }
    /* 不动镜头，只把大卡换锚到离当前大卡最近的一格该歌曲（手动拖走后切歌用） */
    function reanchor(idx) {
      var sx = anchor ? anchor.x - cam.x : innerWidth / 2;
      var sy = anchor ? anchor.y - cam.y : innerHeight / 2;
      var a = nearestTile(idx, sx, sy);
      if (a) anchor = a;
      render();
    }

    function paintCard() {
      var st = adapter.getState() || {};
      var s = songs[selected] || {};
      var isPlayingSong = st.index === selected;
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
      /* 队列高亮 */
      var rows = els.qlist.children;
      for (var i = 0; i < rows.length; i++) rows[i].classList.toggle('on', i === st.index);
    }

    /* 队列列表 */
    els.qlist.innerHTML = songs.map(function (s, i) {
      return '<div class="pw-qrow" data-i="' + i + '">' +
        (s.cover ? '<img src="' + esc(s.cover) + '" alt="" loading="lazy">' : '<img alt="">') +
        '<div style="min-width:0"><div class="qt">' + esc(s.title) + '</div>' +
        '<div class="qs">' + esc(s.singer || s.song || '') + '</div></div>' +
        '<span class="qn">' + (i + 1) + '</span></div>';
    }).join('');
    els.qlist.addEventListener('click', function (e) {
      var row = e.target.closest('.pw-qrow'); if (!row) return;
      selected = +row.dataset.i;
      follow = true;
      adapter.play(selected);
      els.queue.classList.remove('show');
      locate(selected);
      paintCard();
    });

    /* 拖动（指针事件，鼠标/触摸统一）+ 惯性 */
    var drag = null, vel = { x: 0, y: 0 };
    root.addEventListener('pointerdown', function (e) {
      if (e.target.closest('button, input, .pw-queue')) {
        if (els.queue.classList.contains('show') && !e.target.closest('.pw-queue, .pw-fab.list'))
          els.queue.classList.remove('show');
        return;
      }
      if (els.queue.classList.contains('show')) els.queue.classList.remove('show');
      drag = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y, t: performance.now(), moved: 0, id: e.pointerId };
      vel.x = vel.y = 0; anim = null;
      try { root.setPointerCapture(e.pointerId); } catch (err) {}
      wall.classList.add('dragging');
    });
    root.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
      var nx = drag.cx - dx, ny = drag.cy - dy, now = performance.now();
      var dt = Math.max(1, now - drag.t);
      vel.x = (nx - cam.x) / dt * 16; vel.y = (ny - cam.y) / dt * 16;
      cam.x = nx; cam.y = ny; drag.t = now;
      if (drag.moved > 7) follow = false;  // 手动拖走后切歌不再把镜头拽回来
      render();
    });
    function endDrag(e) {
      if (!drag || e.pointerId !== drag.id) return;
      wall.classList.remove('dragging');
      var wasClick = drag.moved < 7;
      if (performance.now() - drag.t > 80) vel.x = vel.y = 0;  // 停稳再松手不甩飞
      drag = null;
      if (wasClick) {
        var el = document.elementFromPoint ? document.elementFromPoint(e.clientX, e.clientY) : null;
        var tile = el && el.closest ? el.closest('.pw-tile') : null;
        if (tile) {
          var t = tiles.find(function (x) { return x.el === tile; });
          if (t && t.song >= 0) {
            if (t.song === selected) {
              var st = adapter.getState() || {};
              if (st.index === selected) adapter.toggle();
              else { follow = true; adapter.play(selected); }
            } else {
              selected = t.song;
              anchor = {x: cam.x + t.cx, y: cam.y + t.cy};  // 大卡就地放大在这一格
            }
            paintCard(); render();
          }
        }
        vel.x = vel.y = 0;
      }
    }
    root.addEventListener('pointerup', endDrag);
    root.addEventListener('pointercancel', endDrag);
    root.addEventListener('wheel', function (e) {
      if (e.target.closest('.pw-queue')) return;
      e.preventDefault(); anim = null; follow = false;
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
      follow = true;
      if (st.index >= 0) { selected = st.index; locate(selected); paintCard(); }
      else if (anchor) flyTo(anchor.x - innerWidth / 2, anchor.y - innerHeight / 2);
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

    /* 主循环：镜头动画 + 惯性；状态轮询：歌词/进度/切歌跟随 */
    function loop() {
      raf = requestAnimationFrame(loop);
      if (anim) {
        var p = Math.min(1, (performance.now() - anim.t0) / anim.dur);
        var e = 1 - Math.pow(1 - p, 3);
        cam.x = anim.x0 + (anim.x1 - anim.x0) * e;
        cam.y = anim.y0 + (anim.y1 - anim.y0) * e;
        if (p >= 1) anim = null;
        render();
      } else if (!drag && (Math.abs(vel.x) > .15 || Math.abs(vel.y) > .15)) {
        cam.x += vel.x; cam.y += vel.y;
        vel.x *= .94; vel.y *= .94;
        render();
      }
    }
    timer = setInterval(function () {
      var st = adapter.getState() || {};
      if (st.index !== lastIndex) {
        lastIndex = st.index;
        if (st.index >= 0) {
          selected = st.index;
          if (follow) locate(selected, 800); else reanchor(selected);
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
    /* 初始镜头：让选中歌曲的一格落在中心附近 */
    cam.x = -innerWidth / 2; cam.y = -innerHeight / 2;
    render(); paintCard();
    locate(selected, 1);
    loop();
    return inst;
  }

  window.PosterWall = { open: open };
})();
