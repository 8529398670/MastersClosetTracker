// What a closet record looks like once opened, and what happens when two
// laptops changed the same one.
//
// A record is { v: 1 , at , data }: at is when it was last edited, by the
// server's clock, which is how "the later edit wins" is decided. Code that
// finds a newer v than it knows shows the record but never writes it.

// The server's time, as far as this laptop knows it. Laptop clocks drift, and
// one an hour fast would otherwise win every conflict.
const ClosetClock = {
  storageKey: "closet-clock",
  // Milliseconds to add to this laptop's clock.
  offset: null,

  now() {
    if ( this.offset === null ) {
      try { this.offset = Number( window.localStorage.getItem( this.storageKey ) ) || 0; } catch ( error ) { this.offset = 0; }
    }
    return Date.now() + this.offset;
  },

  // A reply's Date header, and when its request started and ended. The header
  // has whole seconds, so a small difference says nothing.
  heard( date , began , ended ) {
    const server = Date.parse( date || "" );
    if ( isNaN( server ) || ended < began || ended - began > 5000 ) return;
    const offset = Math.round( server + 500 - ( began + ended ) / 2 );
    this.now();
    if ( Math.abs( offset - this.offset ) < 2000 ) return;
    this.offset = offset;
    try { window.localStorage.setItem( this.storageKey , String( offset ) ); } catch ( error ) { /* kept for this page */ }
  },
};

const ClosetRecords = {
  VERSION: 1,

  wrap( data ) {
    return { v: this.VERSION , at: ClosetClock.now() , data: data };
  },

  // Whether this code may write over value.
  known( value ) {
    return value === null || value.v === this.VERSION;
  },

  fail( code ) {
    return Object.assign( new Error( code ) , { code: code } );
  },

  // DocsSync's merge: fields by themselves where only one side changed them,
  // the later edit where both did. A record deleted elsewhere stays deleted.
  // A setting is one value, so the later edit wins whole.
  merge( edit ) {
    const { mine , theirs } = edit;
    for ( const side of [ mine , theirs ] ) if ( !this.known( side ) ) throw this.fail( "closet_newer" );
    const data = ( value ) => ( value === null ? null : value.data );
    if ( mine === null || theirs === null ) return DocsSync.mergeFields( edit );
    const theirs_later = theirs.at > mine.at;
    const later = theirs_later ? theirs : mine;
    let merged;
    if ( edit.collection === "settings" ) {
      const base = data( edit.base );
      if ( DocsSync.same( base , mine.data ) ) return theirs;
      if ( !DocsSync.same( base , theirs.data ) && !DocsSync.same( mine.data , theirs.data ) ) edit.clashes.push( "" );
      else if ( DocsSync.same( base , theirs.data ) ) return mine;
      merged = later.data;
    } else {
      // A day without a tally has a blank one, so two laptops that each start
      // one have that in common.
      const base = edit.base === null && edit.collection === "day_tallies" ? ClosetRules.tally( null ) : data( edit.base );
      // mergeFields keeps "mine" where both changed a field.
      merged = DocsSync.mergeFields( {
        base: base,
        mine: later.data,
        theirs: ( theirs_later ? mine : theirs ).data,
        clashes: edit.clashes,
      } );
    }
    if ( DocsSync.same( merged , theirs.data ) ) return theirs;
    return { ...later , data: merged };
  },

  at( data , path ) {
    return path.split( "." ).reduce( ( value , name ) => ( value === null || value === undefined ? undefined : value[ name ] ) , data );
  },

  // What a merge with clashes kept and dropped, for the Sync screen.
  dropped( edit , result ) {
    const fields = edit.clashes.map( ( path ) => {
      const read = ( value ) => ( value === null ? null : path === "" ? value.data : this.at( value.data , path ) );
      const kept = read( result );
      const mine = read( edit.mine );
      return { path: path , kept: kept , dropped: DocsSync.same( kept , mine ) ? read( edit.theirs ) : mine };
    } );
    const at = ( value ) => ( value === null ? 0 : value.at );
    return {
      // The same merge run again after a crash is the same note.
      key: [ edit.collection , edit.id , at( edit.mine ) , at( edit.theirs ) ].join( "\n" ),
      collection: edit.collection,
      id: edit.id,
      deleted: result === null,
      at: ClosetClock.now(),
      fields: fields,
    };
  },

  // Check-ins of one family on one day, beyond the first: two laptops can
  // each make one offline. Answers the ids of every visit in such a group.
  doubleVisits( visits ) {
    const days = new Map();
    visits.forEach( ( visit ) => {
      if ( !ClosetRules.counts( visit ) ) return;
      const key = visit.data.client_id + "\n" + visit.data.day;
      days.set( key , ( days.get( key ) || [] ).concat( visit.id ) );
    } );
    return new Set( Array.from( days.values() ).filter( ( ids ) => ids.length > 1 ).flat() );
  },

  // Barcodes that more than one family holds.
  sharedBarcodes( clients ) {
    const holders = new Map();
    clients.forEach( ( client ) => {
      new Set( client.data.barcodes || [] ).forEach( ( code ) => holders.set( code , ( holders.get( code ) || 0 ) + 1 ) );
    } );
    return new Set( Array.from( holders ).filter( ( [ , count ] ) => count > 1 ).map( ( [ code ] ) => code ) );
  },
};

// The dropped values, on this laptop only and sealed like the records.
class ClosetNotes {
  // name: the offline copy's. key: the closet's collection key.
  constructor( name , key , store ) {
    this.name = "notes:" + name;
    this.key = key;
    this.store = store || new VaultStore();
  }

  sealingId() {
    return "conflict-notes";
  }

  // One sealed list: there are few, and they are always read together.
  async change( fn ) {
    // Sealing is quick and synchronous, so it fits inside the transaction.
    const kept = await this.store.update( this.name , ( body ) => {
      const before = body ? JSON.parse( DocsCrypto.openCollection( this.key , this.sealingId() , body ) ) : [];
      const after = fn( before );
      return after === undefined ? undefined : DocsCrypto.sealCollection( this.key , this.sealingId() , JSON.stringify( after ) );
    } );
    return kept ? JSON.parse( DocsCrypto.openCollection( this.key , this.sealingId() , kept ) ) : [];
  }

  list() {
    return this.change( () => undefined );
  }

  add( note ) {
    return this.change( ( notes ) => notes.filter( ( other ) => other.key !== note.key ).concat( note ).slice( -200 ) );
  }

  remove( key ) {
    return this.change( ( notes ) => notes.filter( ( note ) => note.key !== key ) );
  }

  async wipe() {
    await this.store.update( this.name , () => null );
  }
}
