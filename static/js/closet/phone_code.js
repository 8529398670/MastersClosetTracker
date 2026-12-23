// The codes that carry a family's details between their phone and the desk.
// The public website (site/) and the closet app both load this file.
//
// Phone to desk: "MC2-" + base32. A sign-up, or the changes to a family, that
// only an unlocked closet can open. The website never sees it: the phone shows
// it as a QR code and the desk's scanner types it.
//
// On a ticket: what is after the dot in a pass link,
// https://example.org/#<barcode>.<base32>. It has up to two parts. One is
// sealed the same way, so only an unlocked closet can read it; the phone keeps
// it and shows it again with the barcode. The other fills in the edit form, and
// whoever scans the ticket can read it, so it never has a phone number, an email
// or an address: only that the closet has one. The phone takes that part out
// before it keeps the rest (readTicket).
//
// Desk to phone ("Send to phone"): what is after the slash in a link,
// https://example.org/#<barcode>/<base32>. The family's phone has to open it,
// and so can anyone else who scans it. It is only ever on the laptop's screen,
// for a minute, and never printed.
//
// A link on a ticket: what is after "#." in https://example.org/#.<secret>-12.
// The secret is worked out from the website key's private half, so only an
// unlocked closet can, and every laptop gets the same one. From it come a lookup
// id, which the server knows, and a key, which it does not. Under that id the
// server keeps the card, which is what the family may see, and the edit, which
// is what they changed and nobody at the desk has answered yet.
//
// Inside, all are the same: protobuf, deflated when that is smaller, then
// encrypted. Base32 in capitals because a QR code packs that tightly, and
// because a scanner types it right whatever Caps Lock says.
//
// Details travel as a sheet: { field path: value }, with only the fields that
// are meant. One that is absent is unchanged; "" was cleared.
//
//   message Details {
//     string first_name = 1;     string middle_name = 2;  string last_name = 3;
//     uint64 phone = 4;          // ten digits * 2, + 1 when written 555-555-0100
//     string phone_text = 5;     // any other way
//     string email = 6;
//     string street_number = 7;  string street_name = 8;
//     string city = 9;           string state = 10;
//     uint32 zip = 11;           string zip_text = 12;    // likewise
//     string language = 13;      string ticket_name = 14;
//     repeated uint32 people = 15;  // (age + 1) * 8 + spouse * 4 + sex (1 male, 2 female)
//     uint32 family_size = 16;
//     string barcode = 17;       bytes edit = 18;        bytes sign_up = 19;
//     uint64 on_file = 20;       // 2^n for each text field n the closet has that is not told here
//     repeated bytes closed = 21;   // in a link's edit: details for the closet only
//     uint32 all = 22;           // in a link's card: 1 when the phone may see every field
//     repeated bytes hint = 23;  // in a link's card: a text field's number, then its hint
//   }
const PhoneCode = {
  PREFIX: "MC2-",
  shape: /^MC2-([A-Z2-7]+)$/,
  letters: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567",
  // A code is untrusted, and a small one can decompress into a huge text.
  MOST: 64 * 1024,
  MOST_TEXT: 200,
  MOST_PEOPLE: 60,

  TEXTS: {
    1: "identity.first_name" , 2: "identity.middle_name" , 3: "identity.last_name" , 5: "phone_number" , 6: "email_address",
    7: "identity.address.street_number" , 8: "identity.address.street_name" , 9: "identity.address.city" , 10: "identity.address.state" , 12: "identity.address.zipcode",
    13: "language" , 14: "ticket_name",
  },
  PEOPLE: "family_members",
  SIZE: "family_size",
  // What a ticket has with the "minimal" choice of ticket.phone_info, and the
  // most that a phone can read on one. The ticket is printed in the language.
  MINIMAL: [ "identity.first_name" , "identity.middle_name" , "identity.last_name" , "language" , "family_size" , "family_members" ],
  NAMES: [ "identity.first_name" , "identity.middle_name" , "identity.last_name" ],
  // What a card can have a hint of, for a family to tell whether it is right.
  HINTED: [ "identity.first_name" , "identity.middle_name" , "identity.last_name" , "phone_number" , "email_address" , ...[ "street_number" , "street_name" , "city" , "state" , "zipcode" ].map( ( name ) => "identity.address." + name ) ],
  // Only in what a phone gets when families may choose it: having it, also
  // empty, is what shows it on their form.
  TICKET_NAME: "ticket_name",

  fail( code ) { return Object.assign( new Error( code ) , { code: code } ); },

  clean( text ) { return text.replace( /\s+/g , "" ).toUpperCase(); },
  is( text ) { return this.shape.test( this.clean( text ) ); },
  // Perhaps the start of one, still being typed.
  started( text ) { return /^MC2/i.test( text ); },

  // ---- sheets ---------------------------------------------------------------

  paths() { return [ ...Object.values( this.TEXTS ) , this.SIZE , this.PEOPLE ]; },

  person( { age , sex , spouse } ) {
    return { age: Number.isInteger( age ) && age >= 0 ? Math.min( age , 130 ) : -1 , sex: sex === "male" || sex === "female" ? sex : "" , spouse: Boolean( spouse ) };
  },

  // A family's record as a sheet with every field.
  sheet( record ) {
    const sheet = {};
    Object.values( this.TEXTS ).forEach( ( path ) => {
      const found = path.split( "." ).reduce( ( value , name ) => ( value ? value[ name ] : undefined ) , record );
      sheet[ path ] = typeof found === "string" ? found.trim().slice( 0 , this.MOST_TEXT ) : "";
    } );
    sheet[ this.SIZE ] = record.family_size > 0 ? record.family_size : 0;
    sheet[ this.PEOPLE ] = ( record.family_members || [] ).slice( 0 , this.MOST_PEOPLE ).map( ( each ) => this.person( each ) );
    return sheet;
  },

  // A record from a sheet, over another one when given.
  record( sheet , over = {} ) {
    const record = structuredClone( over );
    Object.entries( sheet ).forEach( ( [ path , value ] ) => {
      const names = path.split( "." ) , last = names.pop();
      names.reduce( ( holder , name ) => ( holder[ name ] = holder[ name ] || {} ) , record )[ last ] = structuredClone( value );
    } );
    return record;
  },

  // The desk writes names its own way ("SAMPLE" becomes "Sample"), which is no
  // change.
  same( a , b ) {
    const plain = ( value ) => ( typeof value === "string" ? value.trim().toLowerCase() : JSON.stringify( value ) );
    return plain( a ) === plain( b );
  },

  // The fields of after that differ from before.
  changes( before , after ) {
    return Object.fromEntries( Object.entries( after ).filter( ( [ path , value ] ) => !this.same( before[ path ] , value ) ) );
  },

  // What a sheet says, without its empty fields.
  filled( sheet ) {
    return Object.fromEntries( Object.entries( sheet ).filter( ( [ , value ] ) => ( Array.isArray( value ) ? value.length : value ) ) );
  },

  // A value with most of it left out: "•••-•••-0142". Always as many dots, so
  // they do not say how long it is. One written in an unusual way shows less.
  hint( path , value ) {
    const dots = "•••";
    const start = ( text ) => ( Array.from( text )[ 0 ] || "" ) + dots;
    if ( path === "phone_number" ) {
      const digits = value.replace( /\s*(?:x|ext|#).*$/i , "" ).replace( /\D/g , "" );
      return digits.length < 7 ? dots : ( digits.length < 10 ? dots + "-" : dots + "-" + dots + "-" ) + digits.slice( -4 );
    }
    if ( path === "email_address" ) {
      const [ , name , host , end ] = /^([^\s@]+)@([^\s@]+)\.([^\s@.]+)$/.exec( value ) || [];
      return name ? start( name ) + "@" + start( host ) + "." + end : dots;
    }
    if ( path === "identity.address.zipcode" ) return /^\d{5}(?:-?\d{4})?$/.test( value ) ? value.slice( 0 , 3 ) + "••" : dots;
    if ( path === "identity.address.state" && /^[a-z]{2}$/i.test( value ) ) return value;
    return start( value );
  },

  // ---- protobuf -------------------------------------------------------------

  // Numbers here pass 32 bits, where >> and & stop working.
  varint( number ) {
    const out = [];
    for ( ; number > 127; number = Math.floor( number / 128 ) ) out.push( ( number % 128 ) + 128 );
    return [ ...out , number ];
  },

  // { sheet , barcode , edit , sign_up , on_file , closed , all , hints }. edit is this change's own
  // id, in hex, and sign_up that of a family without a barcode yet, the same
  // however often they change their answers. on_file: paths of text fields.
  // hints: { path: hint }.
  pack( { sheet , barcode = "" , edit = "" , sign_up = "" , on_file = [] , closed = [] , all = false , hints = {} } ) {
    const out = [];
    const number = ( field , value ) => out.push( ...this.varint( field * 8 ) , ...this.varint( value ) );
    const bytes = ( field , value ) => out.push( ...this.varint( field * 8 + 2 ) , ...this.varint( value.length ) , ...value );
    Object.entries( this.TEXTS ).forEach( ( [ field , path ] ) => {
      const text = sheet[ path ];
      if ( text === undefined ) return;
      const dashed = /^[1-9]\d{2}-\d{3}-\d{4}$/.test( text );
      if ( path === "phone_number" && ( dashed || /^[1-9]\d{9}$/.test( text ) ) ) number( 4 , Number( text.replaceAll( "-" , "" ) ) * 2 + ( dashed ? 1 : 0 ) );
      else if ( path === "identity.address.zipcode" && /^[1-9]\d{4}$/.test( text ) ) number( 11 , Number( text ) );
      else bytes( Number( field ) , new TextEncoder().encode( text ) );
    } );
    const people = sheet[ this.PEOPLE ];
    if ( people ) bytes( 15 , people.flatMap( ( { age , sex , spouse } ) => this.varint( ( age + 1 ) * 8 + ( spouse ? 4 : 0 ) + ( { male: 1 , female: 2 }[ sex ] || 0 ) ) ) );
    if ( sheet[ this.SIZE ] ) number( 16 , sheet[ this.SIZE ] );
    if ( barcode ) bytes( 17 , new TextEncoder().encode( barcode ) );
    if ( edit ) bytes( 18 , this.unhex( edit ) );
    if ( sign_up ) bytes( 19 , this.unhex( sign_up ) );
    if ( on_file.length ) number( 20 , Object.keys( this.TEXTS ).filter( ( field ) => on_file.includes( this.TEXTS[ field ] ) ).reduce( ( sum , field ) => sum + 2 ** field , 0 ) );
    closed.forEach( ( each ) => bytes( 21 , each ) );
    if ( all ) number( 22 , 1 );
    Object.keys( this.TEXTS ).filter( ( field ) => hints[ this.TEXTS[ field ] ] ).forEach( ( field ) => bytes( 23 , [ Number( field ) , ...new TextEncoder().encode( hints[ this.TEXTS[ field ] ] ) ] ) );
    return new Uint8Array( out );
  },

  hex( bytes ) { return Array.from( bytes , ( byte ) => byte.toString( 16 ).padStart( 2 , "0" ) ).join( "" ); },
  unhex( text ) { return ( text.match( /../g ) || [] ).map( ( pair ) => parseInt( pair , 16 ) ); },
  newId() { return this.hex( crypto.getRandomValues( new Uint8Array( 6 ) ) ); },

  // Back again. Fields it does not know are passed over.
  unpack( packed ) {
    let at = 0;
    const bad = () => this.fail( "closet_bad_code" );
    const varint = () => {
      let value = 0 , scale = 1;
      for ( let count = 0; count < 7; count += 1 ) {
        if ( at >= packed.length ) throw bad();
        const byte = packed[ at++ ];
        value += ( byte % 128 ) * scale;
        if ( byte < 128 ) return value;
        scale *= 128;
      }
      throw bad();
    };
    const text = ( bytes ) => new TextDecoder( "utf-8" , { fatal: true } ).decode( bytes ).slice( 0 , this.MOST_TEXT );
    const found = { sheet: {} , barcode: "" , edit: "" , sign_up: "" , on_file: [] , closed: [] , all: false , hints: {} };
    while ( at < packed.length ) {
      const tag = varint() , field = Math.floor( tag / 8 );
      if ( tag % 8 === 0 ) {
        const value = varint();
        if ( field === 4 ) {
          const digits = String( Math.floor( value / 2 ) );
          found.sheet.phone_number = value % 2 ? digits.replace( /^(\d{3})(\d{3})/ , "$1-$2-" ) : digits;
        }
        if ( field === 11 ) found.sheet[ "identity.address.zipcode" ] = String( value );
        if ( field === 16 ) found.sheet[ this.SIZE ] = Math.min( value , 1000 );
        if ( field === 20 ) found.on_file = Object.keys( this.TEXTS ).filter( ( each ) => Math.floor( value / 2 ** each ) % 2 ).map( ( each ) => this.TEXTS[ each ] );
        if ( field === 22 ) found.all = value === 1;
        continue;
      }
      if ( tag % 8 !== 2 ) throw bad();
      const size = varint();
      if ( size > packed.length - at ) throw bad();
      const bytes = packed.subarray( at , at + size );
      if ( field === 15 ) {
        const end = at + size , people = [];
        while ( at < end ) {
          const value = varint();
          people.push( this.person( { age: Math.floor( value / 8 ) - 1 , sex: [ "" , "male" , "female" ][ value % 4 ] , spouse: value % 8 >= 4 } ) );
        }
        if ( at !== end || people.length > this.MOST_PEOPLE ) throw bad();
        found.sheet[ this.PEOPLE ] = people;
        continue;
      }
      at += size;
      if ( this.TEXTS[ field ] ) found.sheet[ this.TEXTS[ field ] ] = text( bytes );
      if ( field === 17 ) found.barcode = text( bytes );
      if ( field === 18 ) found.edit = this.hex( bytes.subarray( 0 , 16 ) );
      if ( field === 19 ) found.sign_up = this.hex( bytes.subarray( 0 , 16 ) );
      if ( field === 21 ) found.closed.push( bytes.slice() );
      if ( field === 23 && this.HINTED.includes( this.TEXTS[ bytes[ 0 ] ] ) ) found.hints[ this.TEXTS[ bytes[ 0 ] ] ] = text( bytes.subarray( 1 ) );
    }
    return found;
  },

  // ---- compressing, and base32 ----------------------------------------------

  // stream: a CompressionStream or a DecompressionStream.
  async through( stream , bytes ) {
    const reader = new Blob( [ bytes ] ).stream().pipeThrough( stream ).getReader();
    const parts = [];
    let size = 0;
    for ( ;; ) {
      const { done , value } = await reader.read();
      if ( done ) break;
      size += value.length;
      if ( size > this.MOST ) {
        reader.cancel().catch( () => {} );
        throw this.fail( "closet_bad_code" );
      }
      parts.push( value );
    }
    return new Uint8Array( await new Blob( parts ).arrayBuffer() );
  },

  inflate( bytes ) { return this.through( new DecompressionStream( "deflate-raw" ) , bytes ); },

  // The first byte says which it was. An old phone cannot compress.
  async squeeze( bytes ) {
    let small = bytes;
    try { small = await this.through( new CompressionStream( "deflate-raw" ) , bytes ); } catch ( error ) { /* as it is */ }
    const squeezed = small.length < bytes.length;
    return new Uint8Array( [ squeezed ? 1 : 0 , ...( squeezed ? small : bytes ) ] );
  },

  async unsqueeze( bytes ) {
    if ( bytes[ 0 ] > 1 || !bytes.length ) throw this.fail( "closet_bad_code" );
    return bytes[ 0 ] ? this.inflate( bytes.slice( 1 ) ) : bytes.slice( 1 );
  },

  toBase32( bytes ) {
    let text = "" , value = 0 , bits = 0;
    bytes.forEach( ( byte ) => {
      value = ( ( value << 8 ) | byte ) & 0xFFFF;
      for ( bits += 8; bits >= 5; bits -= 5 ) text += this.letters[ ( value >>> ( bits - 5 ) ) & 31 ];
    } );
    return bits ? text + this.letters[ ( value << ( 5 - bits ) ) & 31 ] : text;
  },

  fromBase32( text ) {
    const out = [];
    let bits = 0 , value = 0;
    for ( const letter of text ) {
      value = ( ( value << 5 ) | this.letters.indexOf( letter ) ) & 0xFFF;
      bits += 5;
      if ( bits >= 8 ) {
        out.push( ( value >>> ( bits - 8 ) ) & 255 );
        bits -= 8;
      }
    }
    return new Uint8Array( out );
  },

  toBase64( bytes ) { return btoa( String.fromCharCode( ...bytes ) ).replaceAll( "+" , "-" ).replaceAll( "/" , "_" ).replace( /=+$/ , "" ); },
  fromBase64( text ) { return Uint8Array.from( atob( text.replaceAll( "-" , "+" ).replaceAll( "_" , "/" ) ) , ( letter ) => letter.charCodeAt( 0 ) ); },

  // ---- the website key ------------------------------------------------------

  CURVE: { name: "ECDH" , namedCurve: "P-256" },

  // A new pair: { public , private }, for the checks in scripts/. The
  // closet's own comes from `config website-key` on the server, which writes
  // the public half to config.yaml and prints the private half once. The
  // website's pages have the public half, which anyone may know. It seals what
  // only the private half opens, and the closet keeps that with its records.
  async makeKey() {
    const pair = await crypto.subtle.generateKey( this.CURVE , true , [ "deriveBits" ] );
    return {
      public: this.toBase64( new Uint8Array( await crypto.subtle.exportKey( "raw" , pair.publicKey ) ) ),
      private: ( await crypto.subtle.exportKey( "jwk" , pair.privateKey ) ).d,
    };
  },

  validKey( text ) {
    if ( !/^[A-Za-z0-9_-]{87}$/.test( text ) ) return false;
    return this.fromBase64( text )[ 0 ] === 4;
  },

  async derive( secret , salt , purpose , bytes ) {
    const from = await crypto.subtle.importKey( "raw" , secret , "HKDF" , false , [ "deriveBits" ] );
    return new Uint8Array( await crypto.subtle.deriveBits( { name: "HKDF" , hash: "SHA-256" , salt: salt , info: new TextEncoder().encode( purpose ) } , from , bytes * 8 ) );
  },

  async cipher( key , iv , tag , more ) {
    const sealing = await crypto.subtle.importKey( "raw" , key , "AES-GCM" , false , [ "encrypt" , "decrypt" ] );
    const how = { name: "AES-GCM" , iv: iv , tagLength: tag * 8 , additionalData: more };
    return {
      seal: async ( bytes ) => new Uint8Array( await crypto.subtle.encrypt( how , sealing , bytes ) ),
      open: async ( bytes ) => new Uint8Array( await crypto.subtle.decrypt( how , sealing , bytes ) ),
    };
  },

  // ---- for the closet only ---------------------------------------------------

  // Sealed with a key made for this one code, whose public half goes in front
  // of it: only its first coordinate, because both points that have it give the
  // same secret. purpose: so that one kind of code never passes for another.
  // more: what it belongs to, which is not in it.
  async exchange( mine , theirs , sent , site , purpose , more ) {
    const secret = new Uint8Array( await crypto.subtle.deriveBits( { name: "ECDH" , public: theirs } , mine , 256 ) );
    const made = await this.derive( secret , new Uint8Array( [ ...sent , ...site ] ) , purpose , 28 );
    return this.cipher( made.slice( 0 , 16 ) , made.slice( 16 ) , 16 , new TextEncoder().encode( more ) );
  },

  async wrap( details , public_key , purpose , more = "" ) {
    const site = this.fromBase64( public_key );
    const theirs = await crypto.subtle.importKey( "raw" , site , this.CURVE , false , [] );
    const mine = await crypto.subtle.generateKey( this.CURVE , false , [ "deriveBits" ] );
    const sent = new Uint8Array( await crypto.subtle.exportKey( "raw" , mine.publicKey ) ).slice( 1 , 33 );
    const { seal } = await this.exchange( mine.privateKey , theirs , sent , site , purpose , more );
    return [ ...sent , ...await seal( await this.squeeze( this.pack( details ) ) ) ];
  },

  // key: the pair of makeKey.
  async unwrap( bytes , key , purpose , more = "" ) {
    if ( !key ) throw this.fail( "closet_no_website_key" );
    try {
      const site = this.fromBase64( key.public ) , sent = bytes.slice( 0 , 32 );
      const halves = ( of ) => ( { x: this.toBase64( of.slice( 1 , 33 ) ) , y: this.toBase64( of.slice( 33 ) ) } );
      const mine = await crypto.subtle.importKey( "jwk" , { kty: "EC" , crv: "P-256" , ...halves( site ) , d: key.private } , this.CURVE , false , [ "deriveBits" ] );
      const theirs = await crypto.subtle.importKey( "raw" , this.point( sent ) , this.CURVE , false , [] );
      const { open } = await this.exchange( mine , theirs , sent , site , purpose , more );
      return this.unpack( await this.unsqueeze( await open( bytes.slice( 32 ) ) ) );
    } catch ( error ) {
      throw this.fail( "closet_bad_code" );
    }
  },

  // ---- phone to desk --------------------------------------------------------

  async seal( details , public_key ) {
    return this.PREFIX + this.toBase32( new Uint8Array( await this.wrap( details , public_key , "masters-closet phone to desk" ) ) );
  },

  // What a code holds: { sheet , barcode , edit , sign_up }.
  async open( text , key ) {
    const found = this.shape.exec( this.clean( text ) );
    if ( !found ) throw this.fail( "closet_bad_code" );
    return this.unwrap( this.fromBase32( found[ 1 ] ) , key , "masters-closet phone to desk" );
  },

  // ---- what a phone can read -------------------------------------------------

  // What to pack of a sheet so that whole gives it back: only the paths, without
  // the empty ones, and which others the closet has.
  told( sheet , paths ) {
    const part = Object.fromEntries( paths.filter( ( path ) => path in sheet ).map( ( path ) => [ path , sheet[ path ] ] ) );
    const small = this.filled( part );
    if ( this.TICKET_NAME in part ) small[ this.TICKET_NAME ] = part[ this.TICKET_NAME ];
    return { sheet: small , on_file: Object.values( this.TEXTS ).filter( ( path ) => path !== this.TICKET_NAME && !paths.includes( path ) && sheet[ path ] ) };
  },

  // Every field again: empty where the closet has nothing, and absent where it
  // has something that was not told.
  whole( { sheet , on_file } ) {
    const all = this.sheet( {} );
    [ this.TICKET_NAME , ...on_file ].forEach( ( path ) => delete all[ path ] );
    return { ...all , ...sheet };
  },

  // Sealed with a key made from the public half, which the website's pages
  // have. That keeps it from other apps that read QR codes, and from nobody who
  // opens the link. purpose: as for exchange. barcode: the one in the same link.
  async linkCipher( public_key , barcode , iv , purpose ) {
    const key = await this.derive( this.fromBase64( public_key ) , new Uint8Array() , purpose , 16 );
    return this.cipher( key , iv , 12 , new TextEncoder().encode( barcode ) );
  },

  async wrapOpen( details , barcode , public_key , purpose ) {
    const iv = crypto.getRandomValues( new Uint8Array( 12 ) );
    const { seal } = await this.linkCipher( public_key , barcode , iv , purpose );
    return [ ...iv , ...await seal( await this.squeeze( this.pack( details ) ) ) ];
  },

  // { sheet , on_file , edit }. The sheet is as whole gives it.
  async unwrapOpen( bytes , barcode , public_key , purpose ) {
    try {
      const { open } = await this.linkCipher( public_key , barcode , bytes.slice( 0 , 12 ) , purpose );
      const found = this.unpack( await this.unsqueeze( await open( bytes.slice( 12 ) ) ) );
      return { sheet: this.whole( found ) , on_file: found.on_file , edit: found.edit };
    } catch ( error ) {
      throw this.fail( "closet_bad_code" );
    }
  },

  // ---- on a ticket ----------------------------------------------------------

  // sealed: the paths only the closet can read, readable: those the phone can.
  // barcode: the one in the same link, so that neither fits another. edit: the
  // change from a phone that the desk answered last. It is a random number that
  // only the phone that made the change knows, and stands in front, after its
  // length: the phone then knows that it is done. Then the readable part, after
  // its length in two bytes, and the sealed one.
  async sealTicket( sheet , barcode , public_key , { sealed = this.paths() , readable = [] , edit = "" } = {} ) {
    const answered = this.unhex( edit );
    const open = readable.length ? await this.wrapOpen( this.told( sheet , readable ) , barcode , public_key , "masters-closet ticket for a phone" ) : [];
    const meant = Object.fromEntries( sealed.map( ( path ) => [ path , sheet[ path ] ] ) );
    const closed = sealed.length ? await this.wrap( { sheet: this.filled( meant ) } , public_key , "masters-closet ticket" , barcode ) : [];
    return this.toBase32( new Uint8Array( [ answered.length , ...answered , open.length >> 8 , open.length & 255 , ...open , ...closed ] ) );
  },

  splitTicket( info ) {
    const bytes = this.fromBase32( this.clean( info ) );
    const at = 1 + Math.min( bytes[ 0 ] || 0 , 16 ) , size = ( bytes[ at ] || 0 ) * 256 + ( bytes[ at + 1 ] || 0 );
    return { edit: this.hex( bytes.slice( 1 , at ) ) , open: bytes.slice( at + 2 , at + 2 + size ) , closed: bytes.slice( at + 2 + size ) };
  },

  // For the phone: { edit , told , rest }. told: { sheet , on_file }, or null
  // when it can read nothing. rest: the ticket's info without the readable
  // part, or "", for the phone to keep: the website's server gets that back as
  // a cookie, and it could read the other.
  async readTicket( info , barcode , public_key ) {
    const { edit , open , closed } = this.splitTicket( info );
    const told = open.length ? await this.unwrapOpen( open , barcode , public_key , "masters-closet ticket for a phone" ).catch( () => null ) : null;
    return { edit: edit , told: told , rest: closed.length ? this.toBase32( new Uint8Array( [ 0 , 0 , 0 , ...closed ] ) ) : "" };
  },

  // For the closet: the sheet in the sealed part, with only the fields it has.
  async openTicket( info , barcode , key ) {
    return ( await this.unwrap( this.splitTicket( info ).closed , key , "masters-closet ticket" , barcode ) ).sheet;
  },

  // ---- a link on a ticket ----------------------------------------------------

  SECRET: /^[A-Z2-7]{26}$/,

  // A family's own secret. private_half: the website key's. round: goes up when
  // they get a new QR code, which ends the links before it.
  async linkSecret( private_half , id , round ) {
    return this.toBase32( await this.derive( this.fromBase64( private_half ) , new TextEncoder().encode( id + "\n" + round ) , "masters-closet family link" , 16 ) );
  },

  // { id , key }: id is where the server keeps the card and the edit.
  async linkKeys( secret ) {
    const from = this.fromBase32( secret );
    return {
      id: this.hex( await this.derive( from , new Uint8Array() , "masters-closet link id" , 16 ) ),
      key: await this.derive( from , new Uint8Array() , "masters-closet link key" , 16 ),
    };
  },

  async linkSeal( { id , key } , packed , purpose ) {
    const iv = crypto.getRandomValues( new Uint8Array( 12 ) );
    const { seal } = await this.cipher( key , iv , 16 , new TextEncoder().encode( purpose + "\n" + id ) );
    return this.toBase64( new Uint8Array( [ ...iv , ...await seal( await this.squeeze( packed ) ) ] ) );
  },

  async linkOpen( { id , key } , text , purpose ) {
    try {
      const bytes = this.fromBase64( text );
      const { open } = await this.cipher( key , bytes.slice( 0 , 12 ) , 16 , new TextEncoder().encode( purpose + "\n" + id ) );
      return this.unpack( await this.unsqueeze( await open( bytes.slice( 12 ) ) ) );
    } catch ( error ) {
      throw this.fail( "closet_bad_code" );
    }
  },

  // What the family may see: { card , mark }. readable: the paths of it. The
  // mark is the same for the same card, so a laptop knows what is there
  // already, and says nothing to anyone without the key. edit: as for sealTicket.
  // hints: whether it has one of what the closet has and they may not read.
  async sealCard( keys , sheet , { readable , barcode = "" , edit = "" , hints = false } ) {
    const told = this.told( sheet , readable );
    const hinted = hints ? told.on_file.filter( ( path ) => this.HINTED.includes( path ) ).map( ( path ) => [ path , this.hint( path , sheet[ path ] ) ] ) : [];
    const packed = this.pack( { ...told , barcode: barcode , edit: edit , all: readable.includes( "phone_number" ) , hints: Object.fromEntries( hinted ) } );
    const sum = new Uint8Array( await crypto.subtle.digest( "SHA-256" , packed ) );
    return { card: await this.linkSeal( keys , packed , "card" ) , mark: this.hex( await this.derive( keys.key , sum , "masters-closet card mark" , 12 ) ) };
  },

  // { sheet , on_file , barcode , edit , all , hints }. The sheet is as whole gives it.
  async openCard( keys , text ) {
    const found = await this.linkOpen( keys , text , "card" );
    return { ...found , sheet: this.whole( found ) };
  },

  // Fields that only the closet may read again, because whoever else has the
  // link reads the edit too.
  async closeFields( keys , sheet , public_key ) {
    return new Uint8Array( await this.wrap( { sheet: sheet } , public_key , "masters-closet link edit" , keys.id ) );
  },

  // edit: names this change. closed: parts from closeFields.
  sealEdit( keys , { sheet , edit , closed = [] } ) {
    return this.linkSeal( keys , this.pack( { sheet: sheet , edit: edit , closed: closed } ) , "edit" );
  },

  // { sheet , edit , closed }.
  openEdit( keys , text ) { return this.linkOpen( keys , text , "edit" ); },

  // For the closet: the same with the closed parts in the sheet. One that does
  // not open is left out.
  async readEdit( keys , text , key ) {
    const found = await this.openEdit( keys , text );
    for ( const part of found.closed ) {
      const more = await this.unwrap( part , key , "masters-closet link edit" , keys.id ).catch( () => null );
      if ( more ) Object.assign( found.sheet , more.sheet );
    }
    return found;
  },

  // A point of the curve from its first coordinate: y² = x³ - 3x + b. A number
  // that is on no point is refused by the browser.
  point( sent ) {
    const p = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
    const b = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
    const x = Array.from( sent ).reduce( ( sum , byte ) => sum * 256n + BigInt( byte ) , 0n );
    let y = 1n , base = ( ( ( x * x * x - 3n * x + b ) % p ) + p ) % p;
    for ( let power = ( p + 1n ) / 4n; power; power >>= 1n ) {
      if ( power & 1n ) y = ( y * base ) % p;
      base = ( base * base ) % p;
    }
    return new Uint8Array( [ 4 , ...sent , ...this.unhex( y.toString( 16 ).padStart( 64 , "0" ) ) ] );
  },

  // ---- desk to phone --------------------------------------------------------

  // Everything in the sheet. edit: as for sealTicket.
  async sealLink( sheet , barcode , public_key , { edit = "" } = {} ) {
    return this.toBase32( new Uint8Array( await this.wrapOpen( { ...this.told( sheet , this.paths() ) , edit: edit } , barcode , public_key , "masters-closet desk to phone" ) ) );
  },

  // { sheet , on_file , edit }.
  async openLink( info , barcode , public_key ) {
    return this.unwrapOpen( this.fromBase32( this.clean( info ) ) , barcode , public_key , "masters-closet desk to phone" );
  },
};
