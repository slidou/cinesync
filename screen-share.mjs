// Capture and room ownership only. Authentication remains the caller's responsibility.
// No frame, mute or inactivity timeout is treated as evidence of capture ending.
export class ScreenShare {
  constructor(io) {
    this.io = io;
    this.state = 'inactive';
    this.local = null;
    this.remote = null;
    this.sequence = 0;
    this.seen = new Map();
    this.timer = null;
  }
  setState(state) { this.state = state; this.io.changed?.(this); }
  allowed(id) { return this.io.peers().includes(id) && this.io.allows(id); }
  message(type, session, extra = {}) {
    return {v: 1, type, session: session.id, seq: session.seq, ...extra};
  }
  send(type, session, peer, extra) {
    if(!this.allowed(peer)) return;
    try { Promise.resolve(this.io.send(this.message(type, session, extra), peer)).catch(() => {}); }
    catch { /* A live session will retry on the next tick or authorized rejoin. */ }
  }
  tick() {
    const s = this.local;
    if(!s) return;
    if(s.stream && s.stream.getVideoTracks()[0]?.readyState !== 'live') { this.stop(); return; }
    for(const peer of this.io.peers()) {
      if(s.granted.has(peer) && s.stream) {
        this.send('live', s, peer, {media: this.describe(s.stream)});
      } else this.send('request', s, peer);
    }
  }
  describe(stream) {
    return {stream: stream.id, video: stream.getVideoTracks()[0]?.id,
      audio: stream.getAudioTracks().filter(t => t.readyState === 'live').map(t => t.id)};
  }
  // Called directly in the owner's click handler: getDisplayMedia retains user activation.
  async start(capture, options) {
    if(this.local || this.remote) return false;
    const s = {id: crypto.randomUUID(), seq: ++this.sequence, stream: null, options,
      granted: new Set(), published: new Map(), ended: null};
    this.local = s;
    this.setState('acquiring');
    this.tick();
    this.timer = setInterval(() => this.tick(), 1500);
    let stream;
    try { stream = await capture(); }
    catch(error) {
      if(this.local === s) { this.stop(); this.io.error?.('capture', error); }
      return false;
    }
    if(this.local !== s) { stream.getTracks().forEach(t => t.stop()); return false; }
    const track = stream.getVideoTracks()[0];
    if(!track || track.readyState === 'ended') {
      stream.getTracks().forEach(t => t.stop()); this.stop();
      this.io.error?.('capture'); return false;
    }
    s.stream = stream;
    s.ended = () => { if(this.local === s) this.stop(); };
    track.addEventListener('ended', s.ended);
    this.setState('local');
    this.io.viewLocal(stream, options);
    for(const peer of s.granted) this.publish(s, peer);
    this.tick();
    return true;
  }
  publish(s, peer) {
    if(this.local !== s || !s.stream || !s.granted.has(peer) || s.published.has(peer) || !this.allowed(peer)) return;
    if(s.stream.getVideoTracks()[0]?.readyState !== 'live') { this.stop(); return; }
    const attempt = {};
    const stream = s.stream;
    s.published.set(peer, attempt);
    this.setState('local');
    this.send('live', s, peer, {media: this.describe(s.stream)});
    try {
      Promise.resolve(this.io.publish(stream, peer, {kind: 'screen', session: s.id, seq: s.seq}))
        .then(cleanup => {
          // 0.26 adds tracks AFTER sending its metadata asynchronously. A stop
          // can happen in between; remove those late senders as well.
          if(this.local !== s || s.published.get(peer) !== attempt || !this.allowed(peer)) {
            if(typeof cleanup === 'function') cleanup();
            else if(this.local !== s) this.io.unpublish(stream, peer);
          }
        })
        .catch(error => {
          if(this.local === s && s.published.get(peer) === attempt) {
            const pc = this.io.connection?.(peer);
            if(this.io.connection && (!pc || ['disconnected', 'failed', 'closed'].includes(pc.connectionState) ||
              ['disconnected', 'failed', 'closed'].includes(pc.iceConnectionState))) {
              this.peerLeave(peer); return;
            }
            this.stop(); this.io.error?.('publish', error);
          }
        });
    } catch(error) { this.stop(); this.io.error?.('publish', error); }
  }
  receive(d, peer) {
    if(!this.allowed(peer) || !d || d.v !== 1 || typeof d.session !== 'string' ||
      d.session.length > 80 || !Number.isSafeInteger(d.seq) || d.seq < 1) return;
    const same = s => s && s.id === d.session && s.seq === d.seq;
    const local = this.local, remote = this.remote;
    if(d.type === 'grant') {
      if(same(local)) {
        local.granted.add(peer);
        this.publish(local, peer);
      }
      return;
    }
    if(d.type === 'deny' || d.type === 'release') {
      if(same(local)) { this.stop(); this.io.error?.(d.type === 'deny' ? 'busy' : 'released'); }
      return;
    }
    const seen = this.seen.get(peer);
    if(seen && (d.seq < seen.seq || (d.seq === seen.seq && (seen.closed || seen.id !== d.session)))) return;
    if(d.type === 'stop') {
      if(remote?.peer === peer && remote.seq <= d.seq) this.clearRemote();
      this.seen.set(peer, {id: d.session, seq: d.seq, closed: true});
      return;
    }
    if(d.type === 'request') {
      if(remote?.peer === peer && same(remote)) { this.send('grant', remote, peer); return; }
      if(local) {
        // An agreed broadcast wins. Concurrent, ungranted requests use the same
        // total order at both ends, including two offline previews meeting again.
        if(local.granted.has(peer) || this.io.self() < peer) {
          this.seen.set(peer, {id: d.session, seq: d.seq, closed: true});
          this.send('deny', {id: d.session, seq: d.seq}, peer); return;
        }
        this.stop(); this.io.error?.('busy');
      }
      if(this.remote) this.clearRemote();
      this.seen.set(peer, {id: d.session, seq: d.seq, closed: false});
      this.remote = {id: d.session, seq: d.seq, peer, stream: null, media: null, cleanups: []};
      this.setState('reconnecting');
      this.send('grant', this.remote, peer);
    } else if(d.type === 'live' && remote?.peer === peer && same(remote)) {
      if(!d.media || typeof d.media.video !== 'string' || typeof d.media.stream !== 'string' ||
        !Array.isArray(d.media.audio) || d.media.audio.length > 8 || !d.media.audio.every(id => typeof id === 'string')) return;
      remote.media = d.media;
      if(!remote.stream) this.io.recover?.(remote);
    }
  }
  receiveStream(stream, peer, meta) {
    const s = this.remote;
    if(!this.allowed(peer) || !s || s.peer !== peer || meta?.kind !== 'screen' ||
      meta.session !== s.id || meta.seq !== s.seq) return false;
    const track = stream.getVideoTracks()[0];
    if(!track || track.readyState === 'ended') return false;
    if(s.stream === stream) return true;
    s.cleanups.splice(0).forEach(fn => fn());
    s.stream = stream;
    const ended = () => { if(this.remote === s) this.clearRemote(false); };
    const muted = () => { if(this.remote === s) this.setState('reconnecting'); };
    const unmuted = () => { if(this.remote === s) this.setState('remote'); };
    for(const [event, handler] of [['ended', ended], ['mute', muted], ['unmute', unmuted]]) {
      track.addEventListener(event, handler);
      s.cleanups.push(() => track.removeEventListener(event, handler));
    }
    const pc = this.io.connection?.(peer);
    if(pc) {
      const connectionChanged = () => {
        if(this.remote !== s) return;
        if(pc.connectionState === 'closed') this.clearRemote(false);
        else if(['disconnected', 'failed'].includes(pc.connectionState)) this.setState('reconnecting');
        else if(pc.connectionState === 'connected' && !track.muted) this.setState('remote');
      };
      pc.addEventListener('connectionstatechange', connectionChanged);
      s.cleanups.push(() => pc.removeEventListener('connectionstatechange', connectionChanged));
    }
    this.setState(track.muted ? 'reconnecting' : 'remote');
    this.io.viewRemote(stream, peer);
    return true;
  }
  clearRemote(retire = true) {
    const s = this.remote;
    if(!s) return;
    this.remote = null;
    this.seen.set(s.peer, {id: s.id, seq: s.seq, closed: retire});
    s.cleanups.splice(0).forEach(fn => fn());
    // Do not stop remote receiver tracks: Chromium can reuse them on renegotiation.
    s.stream = null; s.media = null;
    this.io.clearView();
    this.setState('inactive');
  }
  stop() {
    const s = this.local, r = this.remote;
    if(!s && !r) return;
    this.setState('stopping');
    this.local = null;
    clearInterval(this.timer); this.timer = null;
    if(s) {
      for(const peer of this.io.peers()) this.send('stop', s, peer);
      if(s.stream) {
        const track = s.stream.getVideoTracks()[0];
        if(track && s.ended) track.removeEventListener('ended', s.ended);
        for(const peer of s.published.keys()) {
          try { this.io.unpublish(s.stream, peer); } catch(error) { this.io.error?.('remove', error); }
        }
        s.stream.getTracks().forEach(t => t.stop());
        s.stream = null;
      }
      s.granted.clear(); s.published.clear();
      this.io.clearView();
    }
    if(r) { this.send('release', r, r.peer); this.clearRemote(); }
    this.setState('inactive');
  }
  peerJoin(peer) {
    if(!this.allowed(peer)) return;
    // Old peer IDs are no longer admitted. Keep only the current endpoint's
    // watermark, including when reconnecting the same page/transport identity.
    for(const id of this.seen.keys()) if(id !== peer) this.seen.delete(id);
    // Never start a capture here. Republish only the surviving explicit capture,
    // after the new connection has granted this session again.
    if(this.local) { this.local.granted.delete(peer); this.local.published.delete(peer); this.tick(); }
  }
  peerLeave(peer) {
    if(this.remote?.peer === peer) this.clearRemote(false);
    if(this.local) {
      this.local.granted.delete(peer); this.local.published.delete(peer);
      this.setState(this.local.stream ? 'reconnecting' : 'acquiring');
    }
  }
}

// A receiver created first for a local microphone may keep its generated track
// ID when the remote screen later uses the same transceiver. Match its MID to
// the authenticated connection's current SDP msid, never by kind/order alone.
export function screenReceiverTracks(pc, media) {
  const transceivers = pc.getTransceivers?.() || [];
  const sections = (pc.remoteDescription?.sdp || '').split(/(?=^m=)/m);
  const tracks = pc.getReceivers().map(r => r.track).filter(t => t?.readyState === 'live');
  const find = (id, kind) => {
    for(const section of sections) {
      const lines = section.split(/\r?\n/);
      if(!lines[0].startsWith('m=') || lines[0].split(' ')[1] === '0') continue;
      if(!lines.includes(`a=msid:${media.stream} ${id}`)) continue;
      const mid = lines.find(line => line.startsWith('a=mid:'))?.slice(6);
      const track = transceivers.find(t => t.mid === mid)?.receiver?.track;
      if(track?.kind === kind && track.readyState === 'live') return track;
    }
    if(pc.remoteDescription?.sdp && pc.getTransceivers) return undefined;
    return tracks.find(t => t.kind === kind && t.id === id);
  };
  const video = find(media.video, 'video');
  const audio = media.audio.map(id => find(id, 'audio'));
  if(!video || audio.some(t => !t) || new Set(audio).size !== audio.length) return null;
  return [video, ...audio];
}

// Each asynchronous play result is scoped to the displayed stream. The click
// action remains visible if even muted autoplay is forbidden.
export async function playScreen(video, stream, local, action, current = () => video.srcObject === stream) {
  const hasAudio = stream.getAudioTracks().some(t => t.readyState === 'live');
  const show = label => { if(current()) action(label); };
  video.muted = local || !hasAudio;
  try { await video.play(); if(current()) action(null); }
  catch {
    if(!current()) return;
    if(!local && hasAudio) {
      video.muted = true;
      try { await video.play(); show('Activer le son'); }
      catch { show('Lire le direct et activer le son'); }
    } else show('Lire le direct');
  }
}
