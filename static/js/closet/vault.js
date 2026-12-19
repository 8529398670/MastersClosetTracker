// The closet key in this browser, behind a 4-digit PIN.
//
// The key is sealed twice: with a key made from the PIN (Argon2id), and with
// an AES key the browser will use but not hand out. Four digits stop someone
// who picks up the laptop, not someone who copies its disk (PLAN.md,
// "Accepted limits").
//
// Each try is counted in storage before it is checked, so a reload or a
// second tab wins no extra tries. The last wrong one erases the key. The
// offline copy stays, sealed: a new link with the same key opens it again.

// One small key-value store, where one change is one transaction.
class VaultStore {
  async open() {
    if ( this.db ) return;
    this.db = await new Promise( ( resolve , reject ) => {
      const request = indexedDB.open( "closet-vault" , 1 );
      request.onupgradeneeded = () => request.result.createObjectStore( "kept" );
      request.onsuccess = () => resolve( request.result );
      request.onerror = () => reject( request.error );
    } );
    this.db.onversionchange = () => { this.db.close(); this.db = null; };
  }

  // Runs change( value ) on what name holds and keeps what it answers: null
  // deletes, undefined leaves it alone. Answers what is there afterwards.
  async update( name , change ) {
    await this.open();
    return new Promise( ( resolve , reject ) => {
      const transaction = this.db.transaction( "kept" , "readwrite" );
      const kept = transaction.objectStore( "kept" );
      let answer = null;
      const read = kept.get( name );
      read.onsuccess = () => {
        const before = read.result === undefined ? null : read.result;
        const after = change( before );
        answer = after === undefined ? before : after;
        if ( after === null ) kept.delete( name );
        else if ( after !== undefined ) kept.put( after , name );
      };
      transaction.oncomplete = () => resolve( answer );
      transaction.onerror = () => reject( transaction.error );
      transaction.onabort = () => reject( transaction.error || new Error( "aborted" ) );
    } );
  }

  get( name ) {
    return this.update( name , () => undefined );
  }
}

class ClosetVault {
  static TRIES = 10;
  // One to two seconds in a browser, where Argon2id runs as plain JavaScript. More
  // would slow every unlock and not make four digits hard to guess.
  static OPS = 2;
  static MEM = 8 * 1024 * 1024;

  // scope: the instance. Two instances on one address each have their own key.
  constructor( scope , store ) {
    this.scope = scope;
    this.store = store || new VaultStore();
    this.name = "key:" + scope;
  }

  static validPin( pin ) {
    return /^[0-9]{4}$/.test( pin );
  }

  static fail( code , more ) {
    return Object.assign( new Error( code ) , { code: code } , more );
  }

  async has() {
    return ( await this.store.get( this.name ) ) !== null;
  }

  bound() {
    return DocsCrypto.utf8( "closet-vault/1/" + this.scope );
  }

  // Keeps token behind pin, replacing any key and count from before.
  async save( token , pin ) {
    if ( !ClosetVault.validPin( pin ) ) throw ClosetVault.fail( "pin_format" );
    const sodium = DocsCrypto.sodium;
    const salt = sodium.randombytes_buf( sodium.crypto_pwhash_SALTBYTES );
    const nonce = sodium.randombytes_buf( DocsCrypto.NONCE_BYTES );
    const inner = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
      DocsCrypto.utf8( token ) , this.bound() , null , nonce , DocsCrypto.passphraseKey( pin , salt , ClosetVault.OPS , ClosetVault.MEM ) );
    const device = await crypto.subtle.generateKey( { name: "AES-GCM" , length: 256 } , false , [ "encrypt" , "decrypt" ] );
    const iv = crypto.getRandomValues( new Uint8Array( 12 ) );
    const sealed = new Uint8Array( await crypto.subtle.encrypt( { name: "AES-GCM" , iv: iv , additionalData: this.bound() } , device , inner ) );
    const kept = { v: 1 , salt: salt , nonce: nonce , ops: ClosetVault.OPS , mem: ClosetVault.MEM , iv: iv , sealed: sealed , device: device , tries: 0 };
    await this.store.update( this.name , () => kept );
  }

  // The key, or an error: pin_wrong with left (tries to go), or pin_erased.
  async open( pin ) {
    if ( !ClosetVault.validPin( pin ) ) throw ClosetVault.fail( "pin_format" );
    const kept = await this.store.update( this.name , ( now ) => {
      if ( !now ) return undefined;
      // Ten tries were counted and none of them reset it: there is no eleventh.
      return now.tries >= ClosetVault.TRIES ? null : { ...now , tries: now.tries + 1 };
    } );
    if ( !kept ) throw ClosetVault.fail( "pin_erased" );
    let token;
    try {
      const inner = new Uint8Array( await crypto.subtle.decrypt( { name: "AES-GCM" , iv: kept.iv , additionalData: this.bound() } , kept.device , kept.sealed ) );
      const sodium = DocsCrypto.sodium;
      token = sodium.to_string( sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
        null , inner , this.bound() , kept.nonce , DocsCrypto.passphraseKey( pin , kept.salt , kept.ops , kept.mem ) ) );
    } catch ( error ) {
      const left = ClosetVault.TRIES - kept.tries;
      if ( left > 0 ) throw ClosetVault.fail( "pin_wrong" , { left: left } );
      await this.erase();
      throw ClosetVault.fail( "pin_erased" );
    }
    await this.store.update( this.name , ( now ) => ( now ? { ...now , tries: 0 } : undefined ) );
    return token;
  }

  async erase() {
    await this.store.update( this.name , () => null );
  }
}
