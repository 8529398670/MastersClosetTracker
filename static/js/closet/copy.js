// The full closet copy: one file with every record of the closet as it is
// stored, locked with the closet key. Whoever finds the file can read nothing
// in it, and without the key nobody can, so the key has to be kept too.
//
// The file is JSON: { format , v , made_at , key_id , body }. key_id tells
// which closet key opens it, and body is the records, compressed and sealed as
// every record is. made_at is in there once more, where nobody can change it.

const ClosetCopy = {
  FORMAT: "masters-closet-copy",
  VERSION: 1,
  // What the body is sealed as: no collection of the closet has this name.
  SEALED_AS: "full-closet-copy",

  fail( code ) {
    return Object.assign( new Error( code ) , { code: code } );
  },

  // Answers { bytes , counts , broken }: counts by collection, and how many
  // records could not be read and are not in it.
  async make( store , now ) {
    const records = {} , counts = {};
    let broken = 0;
    for ( const collection of ClosetKeys.COLLECTIONS ) {
      const found = await store.list( collection );
      broken += found.broken;
      // This code does not know all that such a record holds.
      if ( found.records.some( ( record ) => !record.readable ) ) throw this.fail( "closet_newer" );
      records[ collection ] = found.records.map( ( { id , data , at } ) => ( { id: id , at: at , data: data } ) );
      counts[ collection ] = found.records.length;
    }
    const { key } = store.client.scope;
    const text = DocsCrypto.utf8( JSON.stringify( { made_at: now , records: records } ) );
    const body = DocsCrypto.sealCollection( key , this.SEALED_AS , await this.through( new CompressionStream( "gzip" ) , text ) );
    const file = { format: this.FORMAT , v: this.VERSION , made_at: now , key_id: DocsCrypto.b64( key.id ) , body: body };
    return { bytes: new TextEncoder().encode( JSON.stringify( file ) ) , counts: counts , broken: broken };
  },

  // The file as it is, still locked.
  read( bytes ) {
    let file = null;
    try { file = JSON.parse( new TextDecoder( "utf-8" , { fatal: true } ).decode( bytes ) ); } catch ( error ) {
      // One that was cut off still starts like one.
      throw this.fail( new TextDecoder().decode( bytes.subarray( 0 , 64 ) ).includes( this.FORMAT ) ? "copy_damaged" : "copy_unknown" );
    }
    if ( !file || file.format !== this.FORMAT ) throw this.fail( "copy_unknown" );
    if ( file.v !== this.VERSION ) throw this.fail( "copy_newer" );
    if ( typeof file.body !== "string" || typeof file.key_id !== "string" ) throw this.fail( "copy_damaged" );
    return file;
  },

  // Whether the closet key in scope (DocsCrypto.parseToken) is the file's.
  fits( file , scope ) {
    return file.key_id === DocsCrypto.b64( scope.key.id );
  },

  // { made_at , records }: records by collection, each { id , at , data }.
  async open( file , scope ) {
    if ( !this.fits( file , scope ) ) throw this.fail( "copy_key" );
    let held;
    try {
      const packed = DocsCrypto.openCollectionBytes( scope.key , this.SEALED_AS , file.body );
      held = JSON.parse( new TextDecoder().decode( await this.through( new DecompressionStream( "gzip" ) , packed ) ) );
    } catch ( error ) {
      throw this.fail( "copy_damaged" );
    }
    return held;
  },

  async through( stream , bytes ) {
    const reader = new Blob( [ bytes ] ).stream().pipeThrough( stream ).getReader();
    const parts = [];
    for ( ;; ) {
      const { done , value } = await reader.read();
      if ( done ) break;
      parts.push( value );
    }
    const whole = new Uint8Array( parts.reduce( ( sum , part ) => sum + part.length , 0 ) );
    let at = 0;
    parts.forEach( ( part ) => { whole.set( part , at ); at += part.length; } );
    return whole;
  },
};
