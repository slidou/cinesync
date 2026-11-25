// Quality controls never create tracks, publish media or change negotiated codecs.
const sizes = {'720': [1280,720], '1080': [1920,1080], '1440': [2560,1440]};
const rates = ['auto','2','4','6','8','12','16'];
export function qualityOptions(o = {}) {
  return {quality: sizes[o.quality] ? o.quality : '1080',
    fps: [24,30,60].includes(Number(o.fps)) ? Number(o.fps) : 30,
    bitrate: rates.includes(String(o.bitrate)) ? String(o.bitrate) : 'auto', audio: o.audio !== false};
}
export function captureConstraints(options, supported = {}) {
  const o = qualityOptions(options), [width,height] = sizes[o.quality];
  return Object.fromEntries(Object.entries({width, height, frameRate: o.fps})
    .filter(([key]) => supported[key]).map(([key,value]) => [key, {ideal:value, max:value}]));
}
export function captureOptions(options, supported = {}) {
  const o = qualityOptions(options);
  const audio = Object.fromEntries(['echoCancellation','noiseSuppression','autoGainControl']
    .filter(key => supported[key]).map(key => [key,false]));
  return {video: captureConstraints(o, supported), audio: o.audio ? (Object.keys(audio).length ? audio : true) : false,
    selfBrowserSurface:'exclude', systemAudio:'include', surfaceSwitching:'include'};
}
export function trackSettings(track) {
  try { return track?.getSettings?.() || {}; } catch { return {}; }
}

export class VideoQuality {
  constructor({supported = {}, current = () => true, report = () => {}} = {}) {
    this.supported = supported; this.current = current; this.report = report;
    this.epoch = 0; this.revision = 0; this.watches = new Map(); this.queue = Promise.resolve();
  }
  clear() {
    ++this.epoch;
    ++this.revision;
    // Pending browser operations cannot be cancelled. Detach their queue so a
    // new capture can start immediately; epoch/revision guards retire late work.
    this.queue = Promise.resolve();
    for(const [pc,w] of this.watches) pc.removeEventListener('signalingstatechange',w.listener);
    this.watches.clear(); this.stream = null; this.track = null; this.options = null;
    this.captureStatus = null;
  }
  attach(stream, options) {
    this.clear(); this.stream = stream; this.track = stream.getVideoTracks()[0];
    try { this.track.contentHint = 'motion'; } catch { /* Optional browser hint. */ }
    return this.update(options);
  }
  valid(epoch = this.epoch) { return epoch === this.epoch && this.track?.readyState === 'live'; }
  update(options) {
    this.options = qualityOptions(options);
    const epoch = this.epoch, revision = ++this.revision, track = this.track, o = this.options;
    this.captureStatus = 'application en cours';
    // Serialize track constraints and sender transactions, including rapid UI changes.
    this.queue = this.queue.catch(() => {}).then(async () => {
      if(!this.valid(epoch) || revision !== this.revision) return;
      const constraints = captureConstraints(o,this.supported);
      try {
        if(!Object.keys(constraints).length || !track.applyConstraints) throw new Error('contraintes indisponibles');
        await track.applyConstraints(constraints);
        if(!this.valid(epoch) || revision !== this.revision) return;
        this.captureStatus = 'appliquées (mesure ci-dessous)';
      } catch(error) {
        if(!this.valid(epoch) || revision !== this.revision) return;
        this.captureStatus = `refusées : ${error.name || 'Error'}`;
        this.report('Réglage de capture refusé ; le direct continue avec les valeurs réellement capturées.');
      }
      for(const [pc,w] of this.watches) await this.encode(pc,w,epoch,revision);
    });
    return this.queue;
  }
  watch(pc, peer) {
    this.prune();
    if(!pc || this.watches.has(pc)) return this.queue;
    const w = {peer, results:new Map(), generation:0};
    w.listener = () => {
      if(pc.signalingState !== 'stable') return;
      ++w.generation; this.schedule(pc,w);
    };
    this.watches.set(pc,w); pc.addEventListener('signalingstatechange',w.listener);
    return this.schedule(pc,w);
  }
  prune() {
    for(const [pc,w] of this.watches) if(!this.current(pc,w.peer) || pc.signalingState === 'closed') {
      pc.removeEventListener('signalingstatechange',w.listener); this.watches.delete(pc);
    }
  }
  schedule(pc,w) {
    const epoch = this.epoch, revision = this.revision;
    this.queue = this.queue.catch(() => {}).then(() => this.encode(pc,w,epoch,revision));
    return this.queue;
  }
  async encode(pc,w,epoch,revision) {
    const valid = () => this.valid(epoch) && revision === this.revision &&
      this.watches.get(pc) === w && this.current(pc,w.peer);
    if(!valid()) return;
    const sender = pc.getSenders().find(s => s.track === this.track);
    if(!sender) return;
    const key = `${revision}:${w.generation}`;
    if(w.results.get(sender)?.key === key) return;
    if(pc.signalingState !== 'stable') return;
    const result = {key, status:'en attente de négociation', cap:null};
    w.results.set(sender,result);
    try {
      const p = sender.getParameters();
      // The negotiated encoding count/order/rids/codecs/transactionId must survive.
      if(!p.encodings?.length) return;
      p.degradationPreference = 'balanced';
      for(const encoding of p.encodings) {
        if(this.options.bitrate === 'auto') delete encoding.maxBitrate;
        else encoding.maxBitrate = Number(this.options.bitrate) * 1e6;
        encoding.maxFramerate = this.options.fps;
      }
      await sender.setParameters(p);
      if(!valid() || sender.track !== this.track) return;
      const applied = sender.getParameters();
      result.status = 'acceptés';
      result.cap = applied.encodings?.[0]?.maxBitrate ?? null;
    } catch(error) {
      if(!valid()) return;
      result.status = `refusés : ${error.name || 'Error'}`;
      this.report(`Réglage d’encodage ${result.status} ; adaptation native conservée.`);
    }
  }
  encoder(pc) {
    const sender = pc?.getSenders().find(s => s.track === this.track);
    return this.watches.get(pc)?.results.get(sender);
  }
}

const number = x => typeof x === 'number' && Number.isFinite(x) ? x : null;
const dim = r => number(r?.frameWidth) > 0 && number(r?.frameHeight) > 0 ? `${r.frameWidth}×${r.frameHeight}` : null;
export const dimensions = s => number(s?.width) > 0 && number(s?.height) > 0 ? `${s.width}×${s.height}` : null;

// Use a report scoped to the exact RTCRtpSender/Receiver, never the busiest video.
export class VideoStats {
  reset() { this.previous = null; }
  read(report, {direction, track, endpoint, pc}) {
    const rows = [...report.values()], outbound = direction === 'outbound';
    const candidates = rows.filter(r => r.type === `${direction}-rtp` && (r.kind || r.mediaType) === 'video' && r.active !== false)
      .filter(r => {
        const id = outbound ? report.get(r.mediaSourceId)?.trackIdentifier : r.trackIdentifier;
        return id == null || id === track.id;
      });
    // Multiple encodings without an unambiguous primary stream are unavailable.
    const r = candidates.length === 1 ? candidates[0] : null;
    const codec = r && report.get(r.codecId);
    const transport = r && report.get(r.transportId);
    const pair = transport && report.get(transport.selectedCandidatePairId);
    const feedback = r && (report.get(r.remoteId) || rows.find(s => s.type === 'remote-inbound-rtp' && s.localId === r.id));
    const bytes = number(outbound ? r?.bytesSent : r?.bytesReceived);
    const old = this.previous, timestamp = number(r?.timestamp);
    const same = !!r && old?.pc === pc && old.endpoint === endpoint && old.track === track && old.id === r.id && old.ssrc === r.ssrc;
    const dt = same && timestamp != null && old.timestamp != null ? (timestamp-old.timestamp)/1000 : 0;
    const delta = field => same && dt > 0 && number(r?.[field]) != null && number(old?.[field]) != null && r[field] >= old[field]
      ? r[field]-old[field] : null;
    const byteDelta = same && dt > 0 && bytes != null && old.bytes != null && bytes >= old.bytes ? bytes-old.bytes : null;
    const framesField = outbound ? 'framesEncoded' : 'framesDecoded';
    const frames = delta(framesField);
    const packets = outbound ? feedback : r;
    const sample = {resolution:dim(r), fps:number(r?.framesPerSecond) ?? (frames != null ? frames/dt : null),
      bitrate:byteDelta != null ? byteDelta*8/dt : null, codec:codec?.mimeType || null,
      packetsLost:number(packets?.packetsLost), packetsReceived:number(packets?.packetsReceived),
      rtt:pair?.state === 'succeeded' && number(pair.currentRoundTripTime) != null ? pair.currentRoundTripTime*1000 : null,
      limitation:outbound ? r?.qualityLimitationReason || null : null,
      framesEncoded:number(r?.framesEncoded), framesSent:number(r?.framesSent), framesReceived:number(r?.framesReceived),
      framesDecoded:number(r?.framesDecoded), framesDropped:number(r?.framesDropped), freezes:number(r?.freezeCount),
      connection:pc.connectionState, ice:pc.iceConnectionState};
    this.previous = r ? {pc, endpoint, track, id:r.id, ssrc:r.ssrc, timestamp, bytes,
      framesEncoded:r.framesEncoded, framesDecoded:r.framesDecoded} : null;
    return sample;
  }
}
