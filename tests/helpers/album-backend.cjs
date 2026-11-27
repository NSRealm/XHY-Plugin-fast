'use strict';
function backend() {
  let next = 9223372036854775800n;
  const state = {photos: [], albums: [], writes: [], reads: [], failPhoto: false, failCreate: false, mismatch: false};
  const fetcher = async (url, init) => {
    const parsed = new URL(url);
    const p = Object.fromEntries(init.method === 'GET' ? parsed.searchParams : new URLSearchParams(init.body));
    let data;
    if (init.method === 'POST') state.writes.push(parsed.pathname);
    else state.reads.push(parsed.pathname);
    if (parsed.pathname === '/admin/album_photo/add') {
      const photo = {id: String(next++), photo: p.photo, online: 1, shId: p.shId};
      state.photos.push(photo); data = photo.id;
      if (state.failPhoto) throw Error('synthetic lost photo response');
    } else if (parsed.pathname === '/admin/album/addV2') {
      const albumId = String(next++);
      const photos = p.addPhotoList.split(',').map((key, i) => ({...state.photos.find(v => v.id === key), albumId, sortOrder: i}));
      const album = {id: albumId, shId: p.shId, branchId: p.branchId || '0', title: p.title, shootingTime: p.shootingTime,
        publishStatus: 0, type: 1, thumbImg: p.thumbImg, photoCount: photos.length};
      state.albums.push({album, photoList: photos}); data = {id: albumId};
      if (state.failCreate) throw Error('synthetic lost album response');
    } else if (parsed.pathname === '/admin/album/list') {
      const matches = state.albums.filter(v => !p.keyword || v.album.title.includes(p.keyword));
      data = {count: matches.length, list: matches.slice((Number(p.page) - 1) * Number(p.limit), Number(p.page) * Number(p.limit)).map(v => v.album)};
    } else {
      const found = state.albums.find(v => parsed.pathname === '/admin/album/' + v.album.id + '/detail');
      if (!found) throw Error('unexpected fixture path');
      data = structuredClone(found);
      if (state.mismatch) data.album.title = 'synthetic mismatch';
    }
    return {status: 200, ok: true, text: async () => JSON.stringify({errno: 0, data})};
  };
  return {...state, state, fetcher};
}
module.exports = {backend};
