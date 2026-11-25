// Trystero owns discovery, signaling retries/backoff and transport replacement.
// This observer never rejoins the room or restarts ICE. A ping confirms that an
// admitted transport can actually carry data before reporting a recovery.
export class SessionRecovery {
  constructor(io, {interval = 1000, probeEvery = 5000, probeTimeout = 20000, failureAfter = 90000} = {}) {
    Object.assign(this, {io, probeEvery, probeTimeout, failureAfter});
    this.now = io.now || Date.now;
    this.state = 'connecting'; this.peer = null; this.closed = false;
    this.since = this.now(); this.hadPeer = false;
    this.timer = setInterval(() => this.check(), interval);
    this.timer.unref?.();
    this.io.changed(this.state);
  }
  set(state) {
    if(this.closed || this.state === state) return;
    this.state = state; this.io.changed(state);
  }
  usable(pc) {
    return pc.connectionState === 'connected' && ['connected', 'completed'].includes(pc.iceConnectionState);
  }
  attach(id, pc) {
    if(this.closed || !pc || (this.peer?.id === id && this.peer.pc === pc)) return;
    this.detach();
    const peer = {id, pc, confirmed: false, probe: null, nextProbe: 0, unhealthy: null};
    this.peer = peer; this.hadPeer = true;
    peer.check = () => this.check();
    for(const event of ['connectionstatechange', 'iceconnectionstatechange']) pc.addEventListener(event, peer.check);
    this.check();
  }
  detach() {
    const p = this.peer;
    if(!p) return;
    for(const event of ['connectionstatechange', 'iceconnectionstatechange']) p.pc.removeEventListener(event, p.check);
    this.peer = null;
  }
  lost(id, pc = this.peer?.pc) {
    if(this.closed || this.peer?.id !== id || this.peer.pc !== pc) return;
    this.detach(); this.since = this.now(); this.set('reconnecting');
  }
  abandon(p) {
    if(this.peer !== p || this.closed) return;
    this.lost(p.id, p.pc);
    // The caller checks the exact room/PC before cleaning the admission slot.
    this.io.abandon(p.id, p.pc);
  }
  check() {
    if(this.closed) return;
    const now = this.now(), p = this.peer;
    if(!p) {
      const signaling = this.io.signaling();
      this.set(this.hadPeer ? (now - this.since >= this.failureAfter ? 'failed' : 'reconnecting') :
        signaling ? 'waiting' : now - this.since >= this.failureAfter ? 'failed' : 'connecting');
      return;
    }
    if(['closed', 'failed'].includes(p.pc.connectionState) || ['closed', 'failed'].includes(p.pc.iceConnectionState)) {
      this.abandon(p); return;
    }
    if(!this.usable(p.pc)) {
      p.confirmed = false;
      p.unhealthy ??= now;
      this.set('interrupted');
      // 0.26 normally drops disconnected peers after 5s. Bound states stuck in
      // checking/connecting too, without racing its ordinary recovery window.
      if(now - p.unhealthy >= this.probeTimeout) this.abandon(p);
      return;
    }
    p.unhealthy = null;
    if(p.probe) {
      if(now - p.probe.started >= this.probeTimeout) this.abandon(p);
      return;
    }
    if(now < p.nextProbe) return;
    const probe = {started: now}; p.probe = probe;
    if(!p.confirmed) this.set('reconnecting');
    Promise.resolve().then(() => {
      if(!this.closed && this.peer === p && p.probe === probe) return this.io.ping(p.id);
    }).then(() => {
      if(this.closed || this.peer !== p || p.probe !== probe) return;
      p.probe = null; p.nextProbe = this.now() + this.probeEvery;
      if(this.usable(p.pc)) { p.confirmed = true; this.set('connected'); }
    }, () => {
      if(this.closed || this.peer !== p || p.probe !== probe) return;
      this.abandon(p);
    });
  }
  close() {
    if(this.closed) return;
    clearInterval(this.timer); this.timer = null;
    this.detach(); this.closed = true; this.state = 'closed';
  }
}
