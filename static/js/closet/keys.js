// Making the closet, and giving it a new key.
//
// The closet key is made here and never sent: the server gets lockboxes, the
// four collections' own keys sealed with it (DocsCrypto.sealLock). There is no
// other copy to ask for, so closet.js has it saved before anything uses it.

const ClosetKeys = {
  ROOT: "closet",
  COLLECTIONS: [ "clients" , "visits" , "day_tallies" , "settings" ],
  // Tries of one request while the server is busy or out of reach.
  TRIES: 6,
  firstWait: 1000,

  // New keys: token is the closet key as a person keeps it, locks what the
  // server keeps.
  make() {
    const root = DocsCrypto.generateCollectionKey( this.ROOT );
    const made = { token: DocsCrypto.makeToken( this.ROOT , root ) , id: DocsCrypto.b64( root.id ) , keys: {} , locks: {} };
    for ( const collection of this.COLLECTIONS ) {
      made.keys[ collection ] = DocsCrypto.generateCollectionKey( collection );
      made.locks[ collection ] = DocsCrypto.sealLock( made.keys[ collection ] , root , null , null , "" );
    }
    return made;
  },

  // What the server calls the key in token.
  idOf( token ) {
    return DocsCrypto.b64( DocsCrypto.parseToken( token ).key.id );
  },

  async patiently( send ) {
    for ( let attempt = 1; ; attempt++ ) {
      try {
        return await send();
      } catch ( error ) {
        const passing = !error.status || error.status === 429 || error.status >= 502;
        if ( !passing || error.code || attempt >= this.TRIES ) throw error;
        await new Promise( ( resolve ) => setTimeout( resolve , this.firstWait * 2 ** attempt ) );
      }
    }
  },

  // Seals every record again with made's keys and has the server change over.
  // store: the unlocked ClosetStore. admin: Api's closet calls. progress( done ,
  // total ) as it goes. Everyone may work on meanwhile: what they save is
  // sealed again before the server changes over, which it does all at once. If
  // this stops half way, the old key is still the one in use.
  async replace( { store , admin , made , progress } ) {
    const { client } = store;
    const { api } = client;
    const folders = await api.allCollections( 0 , 200 );
    const total = folders.collections.reduce( ( sum , folder ) => sum + folder.count , 0 );
    await this.patiently( () => admin.startClosetKey( made.locks ) );
    let done = 0;
    const send = async ( rows ) => {
      let docs = [] , size = 0;
      const flush = async () => {
        if ( !docs.length ) return;
        const batch = docs;
        docs = [];
        size = 0;
        await this.patiently( () => admin.stageClosetKey( made.id , batch ) );
        done += batch.length;
        if ( progress ) progress( Math.min( done , total ) , total );
      };
      for ( const row of rows ) {
        const text = DocsCrypto.openCollection( await client.keyFor( row.collection ) , row.id , row.body );
        const body = DocsCrypto.sealCollection( made.keys[ row.collection ] , row.id , text );
        // Room for the names around the bodies, which are short.
        if ( docs.length >= folders.max_batch || ( docs.length && size + body.length > folders.max_body_bytes * 0.8 ) ) await flush();
        docs.push( { collection: row.collection , id: row.id , version: row.version , body: body } );
        size += body.length;
      }
      await flush();
    };
    for ( const collection of this.COLLECTIONS ) {
      for ( let offset = 0; offset !== null; ) {
        const page = await api.docs( collection , offset , 200 , true );
        await send( page.docs );
        offset = page.next;
      }
    }
    for ( ;; ) {
      // What this browser saved meanwhile goes first.
      await store.sync.sync();
      const answer = await this.patiently( () => admin.commitClosetKey( made.id ) );
      if ( answer.done ) return;
      for ( let refs = answer.missing; refs.length; ) {
        const found = await api.getDocs( refs );
        await send( found.docs.filter( ( row ) => row.doc ).map( ( row ) => row.doc ) );
        refs = found.more ? refs.slice( found.docs.length ) : [];
      }
    }
  },
};
