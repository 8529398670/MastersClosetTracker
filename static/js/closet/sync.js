// The unlocked closet: the offline copy (DocsSync) and its way to the server.
//
// E2EEDB's browser client (docs_*.js) talks to this app's own server
// (server/routes/closet.go), under /api/closet. Changes by others arrive as
// nudges on the app's live updates (changes.js), not on a stream of their own.

class ClosetApi extends DocsApi {
  // key: which closet key this page holds (ClosetKeys.idOf). The server
  // refuses any other.
  // before(): called ahead of a request when there is no csrf token yet, as
  // after a start without the server. onSignedOut(): the session is over.
  constructor( { key , before , onSignedOut , send } ) {
    super( {
      headers: { "X-Closet-Key": key },
      body: () => ( { csrf_token: Api.csrfToken } ),
      fetch: ( url , options ) => this.toCloset( url , options ),
      retries: 1,
    } );
    this.before = before || ( async () => {} );
    this.onSignedOut = onSignedOut || ( () => {} );
    this.send = send || ( ( url , options ) => fetch( url , options ) );
  }

  async toCloset( url , options ) {
    const began = Date.now();
    const response = await this.send( "/api/closet" + url.slice( "/api".length ) , options );
    ClosetClock.heard( response.headers.get( "Date" ) , began , Date.now() );
    if ( typeof Fresh !== "undefined" ) Fresh.heard( response.headers.get( "X-App-Version" ) );
    if ( response.status === 401 ) this.onSignedOut();
    // Cloudflare's own pages for a server it cannot reach: as good as offline.
    if ( response.status >= 520 ) throw new Error( "unreachable" );
    return response;
  }

  async once( method , path , body ) {
    await this.before();
    return super.once( method , path , body );
  }

  // Ends when the app's stream drops, so DocsSync knows it is not live.
  stream( heard , stop ) {
    return new Promise( ( resolve ) => {
      const done = () => { end(); resolve(); };
      const end = Changes.watch( "closet" , { refresh: () => heard( {} ) , lost: done } );
      stop.addEventListener( "abort" , done );
    } );
  }
}

class ClosetStore {
  // token: from the vault. api: a ClosetApi. stores: { sync , notes } for tests.
  constructor( token , api , stores = {} ) {
    const scope = DocsCrypto.parseToken( token );
    if ( !ClosetStore.usable( scope ) ) throw ClosetRecords.fail( "closet_bad_key" );
    this.name = ClosetStore.nameOf( scope );
    this.client = new DocsClient( { api: api } );
    this.client.scope = scope;
    this.client.holdScope();
    this.notes = new ClosetNotes( this.name , scope.key , stores.notes );
    this.kept = stores.notes || new VaultStore();
    this.sync = new DocsSync( {
      client: this.client,
      name: this.name,
      store: stores.sync,
      merge: ( edit ) => this.merge( edit ),
    } );
  }

  static usable( scope ) {
    return Boolean( scope ) && scope.key.collection === "closet" && DocsCrypto.canWrite( scope.key );
  }

  // The offline copy is found again by the key it is sealed with.
  static nameOf( scope ) {
    return "closet-" + DocsCrypto.b64( scope.key.id );
  }

  // The closet key in text, written as ClosetKeys.make does, or "".
  static keyIn( text ) {
    const scope = DocsCrypto.parseToken( text );
    return ClosetStore.usable( scope ) ? DocsCrypto.makeToken( "closet" , scope.key ) : "";
  }

  // The note is saved before the merge is, so a dropped value is never lost.
  async merge( edit ) {
    const result = ClosetRecords.merge( edit );
    if ( edit.clashes.length ) await this.notes.add( ClosetRecords.dropped( edit , result ) );
    return result;
  }

  // What families sent through their tickets' links, sealed as it came:
  // [ { id , edit } ]. Kept for check-ins without the server.
  async heldEdits() { return await this.kept.get( "links:" + this.name ) || []; }
  holdEdits( rows ) { return this.kept.update( "links:" + this.name , () => ( rows.length ? rows : null ) ); }

  start() { return this.sync.start(); }
  close() { return this.sync.close(); }

  async list( collection ) {
    const rows = await this.sync.list( collection );
    // One that does not open, or is not a record, is left out and counted.
    const good = rows.filter( ( row ) => row.value && row.value.data );
    return { records: good.map( ( row ) => ( { id: row.id , data: row.value.data , at: row.value.at , pending: row.pending , readable: ClosetRecords.known( row.value ) } ) ) , broken: rows.length - good.length };
  }

  async create( collection , data , id ) {
    const at = id || DocsCrypto.newId();
    await this.sync.put( collection , at , ClosetRecords.wrap( data ) );
    return at;
  }

  // Runs change( data ) on a record as it is now and saves what it answers.
  // A record that is gone stays gone.
  async edit( collection , id , change ) {
    await this.sync.update( collection , id , ( now ) => {
      if ( now === null ) throw ClosetRecords.fail( "closet_gone" );
      if ( !ClosetRecords.known( now ) ) throw ClosetRecords.fail( "closet_newer" );
      const data = change( now.data );
      return data === undefined || DocsSync.same( data , now.data ) ? undefined : { ...now , ...ClosetRecords.wrap( data ) };
    } );
  }

  // edit, for a record that may not be there yet: change( null ) then.
  async change( collection , id , change ) {
    await this.sync.update( collection , id , ( now ) => {
      if ( !ClosetRecords.known( now ) ) throw ClosetRecords.fail( "closet_newer" );
      const before = now === null ? null : now.data;
      const data = change( before );
      return DocsSync.same( data , before ) ? undefined : { ...now , ...ClosetRecords.wrap( data ) };
    } );
  }

  // change, for an import and its undo: change answers undefined to leave the
  // record alone, and null to delete it. Answers { before , after } of what was
  // saved, null for no record, or null when nothing was.
  async swap( collection , id , change ) {
    let done = null;
    await this.sync.update( collection , id , ( now ) => {
      if ( !ClosetRecords.known( now ) ) throw ClosetRecords.fail( "closet_newer" );
      const before = now === null ? null : now.data;
      const after = change( before );
      done = after === undefined || DocsSync.same( after , before ) ? null : { before: before , after: after };
      if ( !done ) return undefined;
      return after === null ? null : { ...now , ...ClosetRecords.wrap( after ) };
    } );
    return done;
  }

  remove( collection , id ) {
    return this.sync.delete( collection , id );
  }

  // Changes several records at once on the server, or none of them. It needs
  // the server: an offline queue could end up half sent. refs: [ { collection ,
  // id } ]. work( data ) gets what they hold now, in that order, and answers
  // what they become, null to delete one.
  async together( refs , work ) {
    await this.sync.sync();
    const { state } = await this.sync.status();
    if ( state !== "idle" && state !== "syncing" ) throw ClosetRecords.fail( "closet_needs_server" );
    const key = ( ref ) => DocsSync.key( ref.collection , ref.id );
    const held = await this.sync.store.change( async ( tx ) => {
      const rows = [];
      for ( const ref of refs ) rows.push( { row: await tx.get( "docs" , key( ref ) ) , waiting: await tx.waiting( key( ref ) ) } );
      return { feed: ( await tx.get( "meta" , "at" ) ).feed , rows: rows };
    } );
    const values = [];
    for ( const [ at , { row , waiting } ] of held.rows.entries() ) {
      if ( waiting.length ) throw ClosetRecords.fail( "closet_still_waiting" );
      if ( !row ) throw ClosetRecords.fail( "closet_gone" );
      const value = await this.sync.valueOf( refs[ at ].collection , refs[ at ].id , row.body );
      if ( !ClosetRecords.known( value ) ) throw ClosetRecords.fail( "closet_newer" );
      values.push( value );
    }
    const ops = [];
    for ( const [ at , data ] of work( values.map( ( value ) => value.data ) ).entries() ) {
      const op = { op: data === null ? "delete" : "set" , ...refs[ at ] , if_version: held.rows[ at ].row.version };
      if ( data !== null ) op.body = await this.sync.sealed( op.collection , op.id , { ...values[ at ] , ...ClosetRecords.wrap( data ) } );
      ops.push( op );
    }
    try {
      await this.client.api.batch( { atomic: true , if_feed: held.feed , ops: ops } );
    } catch ( error ) {
      const refused = ( ( error.payload && error.payload.results ) || [] ).find( ( result ) => result.error && result.error !== "not_applied" );
      if ( refused ) throw ClosetRecords.fail( [ "version_conflict" , "no such document" ].includes( refused.error ) ? "closet_changed" : refused.error );
      throw error.status === 0 ? ClosetRecords.fail( "closet_needs_server" ) : error;
    } finally {
      await this.sync.sync();
    }
  }

  async wipe() {
    await this.notes.wipe();
    await this.holdEdits( [] );
    await this.sync.wipe();
  }

  // Counts what is waiting in an offline copy, or deletes it, without its key:
  // for a closet that is locked or whose key was erased.
  static async waitingIn( name ) {
    const database = new SyncDatabase( "e2eedb-sync-" + name );
    await database.open();
    try {
      return ( await database.change( ( tx ) => tx.all( "outbox" ) ) ).length;
    } finally {
      database.close();
    }
  }

  static async wipeCopy( name ) {
    const database = new SyncDatabase( "e2eedb-sync-" + name );
    await database.open();
    await database.change( async ( tx ) => { for ( const store of [ "docs" , "files" , "meta" , "outbox" ] ) await tx.clear( store ); } );
    database.close();
    for ( const each of [ "notes:" , "links:" ] ) await new VaultStore().update( each + name , () => null );
  }
}
