// The unlocked closet: the offline copy (DocsSync) and its way to the server.
//
// E2EEDB's own client talks to this app's relay (server/routes/closet.go),
// which adds the access key this page never has. Changes by others arrive as
// nudges on the app's live updates (changes.js), not on a stream of their own.

class ClosetApi extends DocsApi {
  // scope: the instance the key belongs to; the relay refuses any other.
  // before(): called ahead of a request when there is no csrf token yet, as
  // after a start without the server. onSignedOut(): the session is over.
  constructor( { scope , before , onSignedOut , send } ) {
    super( {
      headers: { "X-Closet-Scope": scope },
      body: () => ( { csrf_token: Api.csrfToken } ),
      fetch: ( url , options ) => this.relay( url , options ),
      retries: 1,
    } );
    this.before = before || ( async () => {} );
    this.onSignedOut = onSignedOut || ( () => {} );
    this.send = send || ( ( url , options ) => fetch( url , options ) );
  }

  async relay( url , options ) {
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

  stream( heard , stop ) {
    return new Promise( ( resolve ) => {
      const end = Changes.watch( "closet" , { refresh: () => heard( {} ) } );
      stop.addEventListener( "abort" , () => { end(); resolve(); } );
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

  // What a browser or a link holds: the half that opens records, without the
  // E2EEDB API key an access key also has. "" when text is no closet key.
  static keyHalf( text ) {
    const scope = DocsCrypto.parseToken( text );
    return ClosetStore.usable( scope ) ? DocsCrypto.makeToken( "relay" , scope.key ) : "";
  }

  // The note is saved before the merge is, so a dropped value is never lost.
  async merge( edit ) {
    const result = ClosetRecords.merge( edit );
    if ( edit.clashes.length ) await this.notes.add( ClosetRecords.dropped( edit , result ) );
    return result;
  }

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

  remove( collection , id ) {
    return this.sync.delete( collection , id );
  }

  async wipe() {
    await this.notes.wipe();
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
    await new VaultStore().update( "notes:" + name , () => null );
  }
}
