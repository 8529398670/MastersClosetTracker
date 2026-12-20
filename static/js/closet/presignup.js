// The pre-signup code: the form a family filled in on the public website, as
// text in a QR code on their phone. The scanner types it at the desk and it
// fills the new user form. Nothing is sent anywhere until staff save it.
//
// "MC1Z-" + base32( deflate-raw( json ) ), or "MC1P-" + base32( json ) from a
// phone that cannot compress. The JSON is a list, without field names. Base32
// because a scanner types it right whatever the keyboard layout or Caps Lock.
//
// The website makes these codes (its join page), and they stay on phones for
// months: the format changes only together with it, under a new number.
const Presignup = {
  shape: /^MC1([ZP])-([A-Z2-7]+)$/,
  letters: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567",
  // More than any form holds. A code is untrusted, and a small one can
  // decompress into a huge text.
  most: 64 * 1024,

  clean( text ) { return text.replace( /\s+/g , "" ).toUpperCase(); },

  is( text ) { return this.shape.test( this.clean( text ) ); },

  // Perhaps the start of one, still being typed.
  started( text ) { return /^MC1/i.test( text ); },

  bytes( text ) {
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

  async inflate( bytes ) {
    const reader = new Blob( [ bytes ] ).stream().pipeThrough( new DecompressionStream( "deflate-raw" ) ).getReader();
    const parts = [];
    let size = 0;
    for ( ;; ) {
      const { done , value } = await reader.read();
      if ( done ) break;
      size += value.length;
      if ( size > this.most ) {
        reader.cancel().catch( () => {} );
        throw new Error( "too long" );
      }
      parts.push( value );
    }
    return new Uint8Array( await new Blob( parts ).arrayBuffer() );
  },

  // What the form holds, or an error when the code is not whole.
  async read( text ) {
    const found = this.shape.exec( this.clean( text ) );
    if ( !found ) throw ClosetRules.fail( "closet_bad_code" );
    try {
      const bytes = this.bytes( found[ 2 ] );
      const list = JSON.parse( new TextDecoder( "utf-8" , { fatal: true } ).decode( found[ 1 ] === "Z" ? await this.inflate( bytes ) : bytes ) );
      return this.record( list );
    } catch ( error ) {
      throw ClosetRules.fail( "closet_bad_code" );
    }
  },

  record( list ) {
    if ( !Array.isArray( list ) ) throw new Error( "not a list" );
    const word = ( value ) => ( typeof value === "string" ? value : "" );
    const address = Array.isArray( list[ 5 ] ) ? list[ 5 ] : [];
    const members = Array.isArray( list[ 7 ] ) ? list[ 7 ] : [];
    return {
      identity: {
        first_name: word( list[ 0 ] ) , middle_name: word( list[ 1 ] ) , last_name: word( list[ 2 ] ),
        address: { street_number: word( address[ 0 ] ) , street_name: word( address[ 1 ] ) , city: word( address[ 2 ] ) , state: word( address[ 3 ] ) , zipcode: word( address[ 4 ] ) },
      },
      phone_number: word( list[ 3 ] ),
      email_address: word( list[ 4 ] ),
      language: word( list[ 6 ] ) || "en",
      family_members: members.filter( Array.isArray ).map( ( [ age , sex , spouse ] ) => ( {
        age: Number.isInteger( age ) && age >= 0 && age < 150 ? age : -1,
        sex: { m: "male" , f: "female" }[ sex ] || "",
        spouse: spouse === 1,
      } ) ),
    };
  },
};
