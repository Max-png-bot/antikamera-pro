/* Visual-only fusion. No alerts, detector evidence or tracking state are changed. */
(function(root){
  function confirmsGlint(track, map, observation, now, epoch, mode, zoom, sw, sh) {
    if (!track || track.level !== 'glint' || track.seen !== true || track.stable !== true ||
        !(track.softMicroGlint === true || track.evidence && track.evidence.A) || !observation || !observation.crop || !Array.isArray(observation.boxes) || !map ||
        observation.epoch !== epoch || observation.mode !== mode || observation.zoom !== zoom ||
        observation.sourceWidth !== sw || observation.sourceHeight !== sh ||
        !Number.isFinite(now) || !Number.isFinite(observation.at) || now-observation.at < 0 || now-observation.at > 300 ||
        !(map.dw>0 && map.dh>0 && map.sw>0 && map.sh>0) ||
        !['sx','sy','dx','dy'].every(k=>Number.isFinite(map[k])) ||
        !Number.isFinite(observation.crop.sx) || !Number.isFinite(observation.crop.sy) || !Number.isFinite(track.x) || !Number.isFinite(track.y)) return false;
    const x=map.sx+(track.x-map.dx+0.5)*map.sw/map.dw-observation.crop.sx;
    const y=map.sy+(track.y-map.dy+0.5)*map.sh/map.dh-observation.crop.sy;
    return observation.boxes.some(b => b.matchedGlint === true && b.score>=0.45 &&
      x>=b.x1-12 && x<=b.x2+12 && y>=b.y1-12 && y<=b.y2+12);
  }
  root.AKPLensFusion={confirmsGlint};
  if(typeof module!=='undefined' && module.exports) module.exports=root.AKPLensFusion;
})(typeof self!=='undefined'?self:globalThis);
