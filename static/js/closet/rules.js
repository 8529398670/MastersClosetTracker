// The closet's rules: days, one family's record, visits, allowances and
// settings. Nothing here reads a clock, the page or the offline copy; what a
// rule needs is passed in.
//
// The rules must answer as the Go app did for every case in testdata/rules.
// scripts/check_rules.js checks that.
//
// A time is ISO text ("2026-06-27T15:00:00Z"), or "" for none. A day is
// "2026-06-27", in the closet's time zone and never the laptop's.

const ClosetDays = {
  HOUR: 3600 * 1000,
  DAY: 24 * 3600 * 1000,
  MONTHS: [ "JAN" , "FEB" , "MAR" , "APR" , "MAY" , "JUN" , "JUL" , "AUG" , "SEP" , "OCT" , "NOV" , "DEC" ],
  formats: new Map(),

  // Offered first where a time zone is chosen.
  COMMON_ZONES: [ "America/New_York" , "America/Chicago" , "America/Denver" , "America/Phoenix" , "America/Los_Angeles" , "America/Anchorage" , "Pacific/Honolulu" ],

  // Whether zone is a name like America/New_York. Browsers also take offsets
  // ("+05:00"), which know no daylight saving.
  validZone( zone ) {
    if ( typeof zone !== "string" || !/^[A-Za-z]/.test( zone ) ) return false;
    try { this.format( zone ); } catch ( error ) { return false; }
    return true;
  },

  format( zone ) {
    if ( !this.formats.has( zone ) ) {
      this.formats.set( zone , new Intl.DateTimeFormat( "en-US" , {
        timeZone: zone , hourCycle: "h23" , era: "short" ,
        year: "numeric" , month: "2-digit" , day: "2-digit" , hour: "2-digit" , minute: "2-digit" , second: "2-digit",
      } ) );
    }
    return this.formats.get( zone );
  },

  two( number ) { return String( number ).padStart( 2 , "0" ); },

  // What a clock on the closet's wall shows at a time.
  wall( at , zone ) {
    const moment = new Date( at );
    const parts = {};
    this.format( zone ).formatToParts( moment ).forEach( ( part ) => { parts[ part.type ] = part.value; } );
    return {
      year: parts.year.padStart( 4 , "0" ) , month: parts.month , day: parts.day,
      hour: parts.hour , minute: parts.minute , second: parts.second,
      ms: String( moment.getUTCMilliseconds() ).padStart( 3 , "0" ),
    };
  },

  // The zone's offset from UTC at a time, in milliseconds.
  offset( ms , zone ) {
    const wall = this.wall( ms , zone );
    return Date.UTC( wall.year , wall.month - 1 , wall.day , wall.hour , wall.minute , wall.second ) - Math.floor( ms / 1000 ) * 1000;
  },

  // The day a time falls on.
  key( at , zone ) {
    const wall = this.wall( at , zone );
    return wall.year + "-" + wall.month + "-" + wall.day;
  },

  real( year , month , day ) {
    const date = new Date( Date.UTC( year , month - 1 , day ) );
    return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  },

  valid( day ) {
    const found = /^(\d{4})-(\d{2})-(\d{2})$/.exec( day );
    return Boolean( found ) && this.real( Number( found[ 1 ] ) , Number( found[ 2 ] ) , Number( found[ 3 ] ) );
  },

  // Midnight at the start of a day, in milliseconds, or null for no such day.
  start( day , zone ) {
    if ( !this.valid( day ) ) return null;
    const midnight = Date.parse( day + "T00:00:00Z" );
    const guess = this.offset( midnight , zone );
    // The clocks may have changed between the guess and the real time.
    return guess === 0 ? midnight : midnight - this.offset( midnight - guess , zone );
  },

  // 2026-06-27 as the screens and tickets show it: 27JUN2026.
  label( day ) {
    if ( !this.valid( day ) ) return day;
    const [ year , month , date ] = day.split( "-" );
    return date + this.MONTHS[ Number( month ) - 1 ] + year;
  },

  // Either form of a day back, or "" when it is neither.
  parse( text ) {
    const day = text.trim();
    if ( this.valid( day ) ) return day;
    const found = /^(\d{2})([A-Za-z]{3})(\d{4})$/.exec( day );
    const month = found ? this.MONTHS.indexOf( found[ 2 ].toUpperCase() ) + 1 : 0;
    if ( !month || !this.real( Number( found[ 3 ] ) , month , Number( found[ 1 ] ) ) ) return "";
    return found[ 3 ] + "-" + this.two( month ) + "-" + found[ 1 ];
  },

  dateText( at , zone ) {
    return at ? this.label( this.key( at , zone ) ) : "";
  },

  timeText( at , zone ) {
    if ( !at ) return "";
    const wall = this.wall( at , zone );
    return wall.hour + ":" + wall.minute + ":" + wall.second + "." + wall.ms;
  },

  // 2026-06-27 11:00, for the spreadsheets.
  minuteText( at , zone ) {
    if ( !at ) return "";
    const wall = this.wall( at , zone );
    return wall.year + "-" + wall.month + "-" + wall.day + " " + wall.hour + ":" + wall.minute;
  },
};

const ClosetText = {
  trim( text ) { return text.replace( /^\p{White_Space}+|\p{White_Space}+$/gu , "" ); },
  words( text ) { return text.split( /\p{White_Space}+/u ).filter( Boolean ); },

  // Letter by letter, so a letter is the same whatever stands beside it.
  lower( text ) {
    return Array.from( text , ( letter ) => ( letter === "\u0130" ? "i" : letter.toLowerCase() ) ).join( "" );
  },

  // Without case and accents, so "José" and "jose" are one word to search.
  fold( text ) {
    return this.lower( text.normalize( "NFD" ).replace( /\p{Mn}/gu , "" ).normalize( "NFC" ) );
  },

  // "JEAN-LUC  o'brien" is "Jean-Luc O'brien": a hyphen starts a new word, an
  // apostrophe or a dot between letters does not. A Chinese character is a
  // word of its own.
  title( text ) {
    const word = /(?:(?!\p{Ideographic})[\p{L}\p{N}\p{M}_])+(?:['’.:·‧․＇．：](?:(?!\p{Ideographic})[\p{L}\p{N}\p{M}_])+)*/gu;
    return this.lower( this.words( text ).join( " " ) ).replace( word , ( found ) => found.replace( /\p{Cased}/u , ( letter ) => {
      const upper = letter.toUpperCase();
      return upper.length > letter.length ? upper[ 0 ] + upper.slice( 1 ).toLowerCase() : upper;
    } ) );
  },

  // How many letters have to change to make one text the other.
  distance( a , b ) {
    const x = Array.from( a ) , y = Array.from( b );
    let before = y.map( ( _ , at ) => at + 1 );
    before.unshift( 0 );
    x.forEach( ( letter , i ) => {
      const now = [ i + 1 ];
      y.forEach( ( other , j ) => now.push( Math.min( before[ j + 1 ] + 1 , now[ j ] + 1 , before[ j ] + ( letter === other ? 0 : 1 ) ) ) );
      before = now;
    } );
    return before[ y.length ];
  },

  order( a , b ) { return a < b ? -1 : a > b ? 1 : 0; },
};

const ClosetRules = {
  NORMAL: "normal",
  DENIED: "denied",
  ITEMS: [ "tops" , "bottoms" , "dresses" , "shoes" , "seasonals" , "accessories" ],
  PEOPLE: [ "boys" , "girls" , "men" , "women" ],
  // Two check-ins of one family closer together than this are a double click,
  // or two volunteers at once.
  RECENT_MS: 2 * 60 * 1000,

  fail( code , more ) {
    return Object.assign( new Error( code ) , { code: code } , more );
  },

  // ---- one family's record --------------------------------------------------

  // What a screen is shown beside the record, worked out from other records.
  // Saving any of it would freeze a copy that goes stale.
  DERIVED: new Set( [
    "uuid" , "id" , "username" , "name_string" , "search_string" , "spanish" , "modified_date" , "modified_time" , "created_date" , "created_time",
    "check_ins" , "failed_check_ins" , "total_guests_admitted" , "balance" , "time_remaining" , "allowed_to_checkin" , "similar_users",
    "last_check_in_date" , "last_check_in_time" , "check_in_count" , "duplicate_barcode",
  ] ),

  text( value ) {
    if ( value === undefined || value === null ) return "";
    if ( typeof value !== "string" ) throw this.fail( "closet_invalid" );
    return value;
  },

  whole( value ) {
    if ( value === undefined || value === null ) return 0;
    if ( !Number.isSafeInteger( value ) ) throw this.fail( "closet_invalid" );
    return value;
  },

  flag( value ) {
    if ( value === undefined || value === null ) return false;
    if ( typeof value !== "boolean" ) throw this.fail( "closet_invalid" );
    return value;
  },

  list( value , each ) {
    if ( value === undefined || value === null ) return [];
    if ( !Array.isArray( value ) ) throw this.fail( "closet_invalid" );
    return value.map( each );
  },

  object( value ) {
    if ( value === undefined || value === null ) return {};
    if ( typeof value !== "object" || Array.isArray( value ) ) throw this.fail( "closet_invalid" );
    return value;
  },

  // The account holder, a family member, or someone who may shop for them.
  person( value ) {
    const raw = this.object( value );
    const address = this.object( raw.address ) , birth = this.object( raw.date_of_birth );
    return {
      ...raw,
      first_name: this.text( raw.first_name ),
      middle_name: this.text( raw.middle_name ),
      last_name: this.text( raw.last_name ),
      address: {
        ...address,
        street_number: this.text( address.street_number ),
        street_name: this.text( address.street_name ),
        address_two: this.text( address.address_two ),
        city: this.text( address.city ),
        state: this.text( address.state ),
        zipcode: this.text( address.zipcode ),
      },
      date_of_birth: { ...birth , month: this.text( birth.month ) , day: this.whole( birth.day ) , year: this.whole( birth.year ) },
      // -1 is an age nobody gave.
      age: this.whole( raw.age ),
      sex: this.text( raw.sex ),
      height: this.text( raw.height ),
      eye_color: this.text( raw.eye_color ),
      spouse: this.flag( raw.spouse ),
    };
  },

  // A whole record from what a form or the store holds: every field there,
  // the derived ones gone, and any other kept as it is.
  family( value ) {
    const raw = this.object( value );
    const kept = {};
    Object.keys( raw ).forEach( ( name ) => { if ( !this.DERIVED.has( name ) ) kept[ name ] = raw[ name ]; } );
    const record = {
      ...kept,
      verified: this.flag( raw.verified ),
      barcodes: this.list( raw.barcodes , ( code ) => this.text( code ) ),
      email_address: this.text( raw.email_address ),
      phone_number: this.text( raw.phone_number ),
      identity: this.person( raw.identity ),
      authorized_aliases: this.list( raw.authorized_aliases , ( each ) => this.person( each ) ),
      family_size: this.whole( raw.family_size ),
      family_members: this.list( raw.family_members , ( each ) => this.person( each ) ),
      language: this.text( raw.language ) || ( raw.spanish === true ? "es" : "" ),
      created_at: this.text( raw.created_at ),
    };
    return this.dated( record , this.object( raw.barcode_assigned ) );
  },

  // record with its barcodes' dates, or without the field when there are none.
  dated( record , assigned ) {
    const { barcode_assigned: _ , ...rest } = record;
    return Object.keys( assigned ).length ? { ...rest , barcode_assigned: { ...assigned } } : rest;
  },

  // "Maria Elena Lopez"
  name( record ) {
    const { first_name , middle_name , last_name } = record.identity;
    return [ first_name , middle_name , last_name ].filter( Boolean ).join( " " );
  },

  // "Maria-Elena-Lopez"
  username( record ) {
    return ClosetText.words( this.name( record ) ).join( "-" );
  },

  // The words a name search looks at: the holder's names, and those of anyone
  // who may shop for them.
  searchWords( record ) {
    const names = [ record.identity , ...record.authorized_aliases ].flatMap( ( each ) => [ each.first_name , each.middle_name , each.last_name ] );
    return Array.from( new Set( names.flatMap( ( name ) => ClosetText.fold( name ).split( /[^\p{L}\p{Nd}]+/u ) ).filter( Boolean ) ) );
  },

  // Names in title case, no stray spaces, each barcode once, and a family no
  // smaller than the people listed.
  normalize( record ) {
    const { identity } = record;
    const trim = ( text ) => ClosetText.trim( text );
    return {
      ...record,
      identity: {
        ...identity,
        first_name: ClosetText.title( identity.first_name ),
        middle_name: ClosetText.title( identity.middle_name ),
        last_name: ClosetText.title( identity.last_name ),
        address: { ...identity.address , zipcode: trim( identity.address.zipcode ) },
      },
      email_address: trim( record.email_address ),
      phone_number: trim( record.phone_number ),
      language: ClosetText.lower( trim( record.language ) ),
      barcodes: Array.from( new Set( record.barcodes.map( trim ).filter( Boolean ) ) ),
      family_size: Math.max( record.family_size , record.family_members.length + 1 ),
    };
  },

  // At most max people, the holder included (0: no limit). A family that was
  // already larger keeps everyone, and only growth is refused.
  clamp( record , max , existing ) {
    if ( max <= 0 ) return record;
    const allowed = Math.max( max , existing );
    return { ...record , family_members: record.family_members.slice( 0 , allowed - 1 ) , family_size: Math.min( record.family_size , allowed ) };
  },

  // Only ever turns it on.
  autoVerify( record , zipcode ) {
    return zipcode !== "" && record.identity.address.zipcode === zipcode ? { ...record , verified: true } : record;
  },

  // When each barcode was put on the record. One the record already had keeps
  // its date, or stays without; a new one gets now.
  barcodeDates( barcodes , previous , now ) {
    const had = new Set( previous ? previous.barcodes : [] );
    const dates = ( previous && previous.barcode_assigned ) || {};
    const assigned = {};
    barcodes.forEach( ( code ) => {
      if ( Object.prototype.hasOwnProperty.call( dates , code ) ) assigned[ code ] = dates[ code ];
      else if ( !had.has( code ) ) assigned[ code ] = now;
    } );
    return assigned;
  },

  // A number for a family without a card, so every ticket has one: ten digits,
  // the first a 9. Random, because two laptops counting give it out twice.
  mintBarcode( taken ) {
    for ( let round = 0; round < 100; round++ ) {
      const [ drawn ] = crypto.getRandomValues( new BigUint64Array( 1 ) );
      const code = this.virtual( drawn );
      if ( !taken( code ) ) return code;
    }
    throw this.fail( "closet_no_barcode" );
  },

  virtual( number ) {
    return "9" + String( number % 1000000000n ).padStart( 9 , "0" );
  },

  // The same from a family's id, for an import: run twice, it gives out the
  // same number.
  async derivedBarcode( id , taken ) {
    for ( let salt = 0; ; salt++ ) {
      const sum = await crypto.subtle.digest( "SHA-256" , new TextEncoder().encode( id + "/" + salt ) );
      const code = this.virtual( new DataView( sum ).getBigUint64( 0 ) );
      if ( !taken( code ) ) return code;
    }
  },

  // Every rule of a save. previous is the record before it, or null. about:
  // { now , max_family_size , zipcode , taken }.
  prepare( record , previous , about ) {
    let ready = this.normalize( this.family( record ) );
    ready = this.clamp( ready , about.max_family_size , previous ? previous.family_size : 0 );
    ready = this.autoVerify( ready , about.zipcode );
    if ( !ready.barcodes.length ) ready = { ...ready , barcodes: [ this.mintBarcode( about.taken ) ] };
    return this.dated( ready , this.barcodeDates( ready.barcodes , previous , about.now ) );
  },

  // Why two records look like one family. Names (emails, streets) are alike
  // when fewer than threshold letters differ.
  compare( a , b , threshold ) {
    const alike = ( x , y ) => x !== "" && y !== "" && ClosetText.distance( ClosetText.fold( x ) , ClosetText.fold( y ) ) < threshold;
    const one = a.identity , two = b.identity;
    const born = one.date_of_birth , other = two.date_of_birth;
    return {
      name: this.namesAlike( a , b , threshold ),
      email: alike( a.email_address , b.email_address ),
      phone: a.phone_number !== "" && a.phone_number === b.phone_number,
      address: alike( one.address.street_number , two.address.street_number ) && alike( one.address.street_name , two.address.street_name ),
      birthday: born.year !== 0 && born.month !== "" && born.day !== 0 && born.year === other.year && born.month === other.month && born.day === other.day,
      barcode: a.barcodes.some( ( code ) => code !== "" && b.barcodes.includes( code ) ),
    };
  },

  namesAlike( a , b , threshold ) {
    return [ "first_name" , "last_name" ].every( ( part ) => {
      const x = a.identity[ part ] , y = b.identity[ part ];
      return x !== "" && y !== "" && ClosetText.distance( ClosetText.fold( x ) , ClosetText.fold( y ) ) < threshold;
    } );
  },

  // One record from several: kept's own details win, and one it lacks comes
  // from the others. Every barcode stays, with its earliest date. about is
  // prepare's.
  merge( kept , others , about ) {
    const blank = ( text ) => ClosetText.trim( text ) === "";
    const empty = ( value ) => Object.values( value ).every( ( each ) => each === "" || each === 0 );
    const shopper = ( person ) => ClosetText.fold( person.first_name + " " + person.last_name );
    const record = { ...kept , barcodes: kept.barcodes.slice() , authorized_aliases: kept.authorized_aliases.slice() , identity: { ...kept.identity } };
    const assigned = { ...kept.barcode_assigned };
    const shoppers = new Set( kept.authorized_aliases.map( shopper ) );
    let largest = kept.family_size;
    others.forEach( ( other ) => {
      record.barcodes.push( ...other.barcodes );
      Object.entries( other.barcode_assigned || {} ).forEach( ( [ code , at ] ) => {
        if ( !assigned[ code ] || Date.parse( at ) < Date.parse( assigned[ code ] ) ) assigned[ code ] = at;
      } );
      [ "email_address" , "phone_number" , "language" ].forEach( ( name ) => { if ( blank( record[ name ] ) ) record[ name ] = other[ name ]; } );
      if ( blank( record.identity.middle_name ) ) record.identity.middle_name = other.identity.middle_name;
      [ "address" , "date_of_birth" ].forEach( ( name ) => { if ( empty( record.identity[ name ] ) ) record.identity[ name ] = other.identity[ name ]; } );
      other.authorized_aliases.forEach( ( person ) => {
        if ( shoppers.has( shopper( person ) ) ) return;
        shoppers.add( shopper( person ) );
        record.authorized_aliases.push( person );
      } );
      if ( !kept.family_members.length && other.family_members.length > record.family_members.length ) record.family_members = other.family_members;
      record.verified = record.verified || other.verified;
      // Whoever asked for less of their name on paper keeps that.
      const less = [ "none" , "last" ].find( ( choice ) => choice === record.ticket_name || choice === other.ticket_name );
      if ( less ) record.ticket_name = less;
      if ( other.created_at && ( !record.created_at || Date.parse( other.created_at ) < Date.parse( record.created_at ) ) ) record.created_at = other.created_at;
      Object.keys( other ).forEach( ( name ) => { if ( record[ name ] === undefined && name !== "barcode_assigned" ) record[ name ] = other[ name ]; } );
      largest = Math.max( largest , other.family_size );
    } );
    return this.prepare( record , { family_size: largest , barcodes: record.barcodes , barcode_assigned: assigned } , about );
  },

  // ---- visits ---------------------------------------------------------------

  // A visit from the store with every field there. A visit is { id , data }.
  visit( value ) {
    const raw = this.object( value );
    const counts = ( found ) => {
      const read = {};
      Object.entries( this.object( found ) ).forEach( ( [ name , count ] ) => { read[ name ] = this.whole( count ); } );
      return read;
    };
    if ( !raw.client_id || isNaN( Date.parse( raw.at ) ) ) throw this.fail( "closet_invalid" );
    return {
      ...raw,
      client_id: this.text( raw.client_id ),
      name: this.text( raw.name ),
      at: raw.at,
      day: this.text( raw.day ),
      kind: this.text( raw.kind ),
      shopping_for: this.whole( raw.shopping_for ),
      items: counts( raw.items ),
      people: counts( raw.people ),
      guests: this.whole( raw.guests ),
    };
  },

  // Whether it counts as a visit; a refused one is kept but counts for nothing.
  counts( visit ) {
    return visit.data.kind !== this.DENIED;
  },

  byTime( a , b ) {
    return Date.parse( a.data.at ) - Date.parse( b.data.at ) || ClosetText.order( a.id , b.id );
  },

  // The newest visit that counts, or null.
  lastVisit( history ) {
    return history.filter( ( visit ) => this.counts( visit ) ).sort( ( a , b ) => this.byTime( a , b ) ).pop() || null;
  },

  // When a visit's day began, which is what waiting is counted from: coming at
  // 4 pm one month and 10 am the next is fine.
  dayStart( visit , zone ) {
    const start = ClosetDays.start( visit.data.day , zone );
    return start === null ? Date.parse( visit.data.at ) : start;
  },

  // Whether a family may come again yet.
  cooloff( history , now , days , zone ) {
    const last = this.lastVisit( history );
    const left = last ? days * ClosetDays.DAY - ( Date.parse( now ) - this.dayStart( last , zone ) ) : 0;
    return {
      allowed: left <= 0,
      time_remaining_ms: Math.max( left , 0 ),
      days_remaining: left > 0 ? Math.floor( left / ClosetDays.DAY ) : 0,
      first_ever: !last,
    };
  },

  // What is left of the allowance: so much for each person, less what the
  // visits of the last cooloff days took.
  balance( history , family_size , allowance , now , days , zone ) {
    const people = Math.max( family_size , 1 );
    const since = Date.parse( now ) - days * ClosetDays.DAY;
    const used = {};
    history.forEach( ( visit ) => {
      if ( !this.counts( visit ) || this.dayStart( visit , zone ) < since ) return;
      Object.entries( visit.data.items ).forEach( ( [ item , count ] ) => { used[ item ] = ( used[ item ] || 0 ) + count; } );
    } );
    const line = ( each , item ) => {
      const limit = each * people , taken = used[ item ] || 0;
      return { available: Math.max( 0 , limit - taken ) , limit: limit , used: taken };
    };
    const total = allowance.general.total * people;
    return {
      general: {
        total: total,
        // A ticket's "tops" is its count of all clothing.
        available: Math.max( 0 , total - ( used.tops || 0 ) ),
        tops: line( allowance.general.tops , "tops" ),
        bottoms: line( allowance.general.bottoms , "bottoms" ),
        dresses: line( allowance.general.dresses , "dresses" ),
      },
      shoes: line( allowance.shoes , "shoes" ),
      seasonals: line( allowance.seasonals , "seasonals" ),
      accessories: line( allowance.accessories , "accessories" ),
    };
  },

  // The check-in screen's ticket with every number sane. Nobody of the family
  // shopping (0) is fine when only guests do.
  cleanTicket( request , default_clothing ) {
    const number = ( name ) => Math.min( Math.max( this.whole( request[ name ] ) , 0 ) , 1000 );
    const cleaned = { family_name: this.text( request.family_name ) , language: this.text( request.language ) , print_guest_tickets: this.flag( request.print_guest_tickets ) , again: this.flag( request.again ) };
    [ "shopping_for" , "clothing_per_person" , "pants_limit" , "shoes_limit" , "accessories_limit" , "seasonal_limit" , ...this.PEOPLE , "guests" ].forEach( ( name ) => { cleaned[ name ] = number( name ); } );
    if ( !cleaned.clothing_per_person ) cleaned.clothing_per_person = Math.min( default_clothing , 1000 );
    return cleaned;
  },

  // The visit a cleaned ticket describes. The ticket is kept with it, so a
  // reprint is the same whatever the settings say by then.
  shoppingVisit( { client_id , name , ticket , barcode , at , zone , station } ) {
    const people = ticket.shopping_for;
    return {
      client_id: client_id,
      name: name,
      at: at,
      day: ClosetDays.key( at , zone ),
      kind: this.NORMAL,
      shopping_for: people,
      items: {
        tops: ticket.clothing_per_person * people,
        bottoms: ticket.pants_limit * people,
        shoes: ticket.shoes_limit * people,
        seasonals: ticket.seasonal_limit * people,
        accessories: ticket.accessories_limit * people,
      },
      people: { boys: ticket.boys , girls: ticket.girls , men: ticket.men , women: ticket.women },
      guests: ticket.guests,
      ticket: {
        clothing_per_person: ticket.clothing_per_person,
        pants_limit: ticket.pants_limit,
        shoes_limit: ticket.shoes_limit,
        accessories_limit: ticket.accessories_limit,
        seasonal_limit: ticket.seasonal_limit,
        family_name: ticket.family_name,
        language: ticket.language,
        barcode: barcode,
        print_guest_tickets: ticket.print_guest_tickets,
        ...( ticket.number ? { number: ticket.number } : {} ),
      },
      ...( station ? { station: station } : {} ),
    };
  },

  // ---- collection days ------------------------------------------------------

  // How many were served on handwritten tickets: { shopped_for , note }.
  tally( value ) {
    const raw = this.object( value );
    return { ...raw , shopped_for: this.whole( raw.shopped_for ) , note: this.text( raw.note ) };
  },

  // One row for each day, newest first. tallies: day -> tally. A day served
  // only on paper is there too.
  dayTotals( visits , tallies ) {
    const days = new Map();
    const row = ( day ) => {
      if ( !days.has( day ) ) days.set( day , { day: day , count: 0 , shopped_for: 0 , manual_shopped_for: 0 } );
      return days.get( day );
    };
    visits.forEach( ( visit ) => {
      if ( !this.counts( visit ) ) return;
      row( visit.data.day ).count += 1;
      row( visit.data.day ).shopped_for += visit.data.shopping_for;
    } );
    tallies.forEach( ( tally , day ) => { if ( tally.shopped_for > 0 ) row( day ).manual_shopped_for = tally.shopped_for; } );
    return Array.from( days.values() ).sort( ( a , b ) => ClosetText.order( b.day , a.day ) );
  },
};

// What an admin can change. The closet's settings are records everyone shares,
// one for each, so two admins changing two of them both keep their change. A
// laptop's own (its printer, its name) stay on it.
//
// One nobody changed has no record and reads as its default.
const ClosetSettings = {
  fields: [
    { path: "max_family_size" , section: "allowance" , kind: "int" , def: 0 , low: 0 , high: 50 },
    { path: "balance.general.total" , section: "allowance" , kind: "int" , def: 6 , low: 0 , high: 100 },
    { path: "balance.general.tops" , section: "allowance" , kind: "int" , def: 6 , low: 0 , high: 100 },
    { path: "balance.general.bottoms" , section: "allowance" , kind: "int" , def: 3 , low: 0 , high: 100 },
    { path: "balance.general.dresses" , section: "allowance" , kind: "int" , def: 1 , low: 0 , high: 100 },
    { path: "balance.shoes" , section: "allowance" , kind: "int" , def: 1 , low: 0 , high: 100 },
    { path: "balance.seasonals" , section: "allowance" , kind: "int" , def: 1 , low: 0 , high: 100 },
    { path: "balance.accessories" , section: "allowance" , kind: "int" , def: 2 , low: 0 , high: 100 },
    { path: "check_in_cooloff_days" , section: "check_in" , kind: "int" , def: 30 , low: 0 , high: 365 },
    { path: "similarity_threshold" , section: "check_in" , kind: "int" , def: 3 , low: 0 , high: 10 },
    { path: "auto_verify_zipcode" , section: "check_in" , kind: "text" , def: "45424" , problem: "closet_setting_zipcode" , check: ( text ) => text === "" || /^[0-9]{5}$/.test( text ) },
    { path: "time_zone" , section: "check_in" , kind: "text" , zones: true , def: "America/New_York" , problem: "closet_setting_time_zone" , check: ( text ) => ClosetDays.validZone( text ) },
    { path: "ical_url" , section: "check_in" , kind: "text" , def: "" , problem: "closet_setting_url" , check: ( text ) => text === "" || /^https?:\/\/\S+$/.test( text ) },
    // "qr": one code with the barcode in it. "barcode": the striped one.
    // "both": that, with the phone pass beside it.
    { path: "ticket.style" , section: "ticket" , kind: "choice" , def: "qr" , choices: [ "qr" , "barcode" , "both" ] },
    { path: "ticket.name" , section: "ticket" , kind: "choice" , def: "full" , choices: [ "full" , "last" , "none" ] },
    { path: "ticket.public_url" , section: "site" , kind: "text" , def: "" , problem: "closet_setting_site" , check: ( text ) => text === "" || /^https?:\/\/[^\s\/]+$/.test( text ) },
    // cards: choices shown side by side with what each one means. when: the
    // choice that a setting belongs to.
    //
    // "link": the QR code is a link to the family's info on the website, which
    // they can change there. "info": the code holds the info itself. Both need
    // the website and its key (phone_code.js). "number": only the barcode.
    { path: "ticket.code_holds" , section: "code" , kind: "choice" , cards: true , def: "link" , choices: [ "link" , "info" , "number" ] },
    // How much of their info the link shows. "hints": the minimal part
    // without the names, and of names, phone, email and address a few letters
    // (PhoneCode.hint).
    { path: "ticket.link_info" , when: [ "ticket.code_holds" , "link" ] , section: "code" , kind: "choice" , cards: true , def: "minimal" , choices: [ "minimal" , "hints" , "all" ] },
    // How much of it is inside a ticket's QR code.
    { path: "ticket.phone_info" , when: [ "ticket.code_holds" , "info" ] , section: "code" , kind: "choice" , cards: true , def: "minimal" , choices: [ "minimal" , "all" ] },
    // Whether the minimal part of them can be read by the phone that scans it,
    // to fill in its edit form.
    { path: "ticket.fill_form" , when: [ "ticket.code_holds" , "info" ] , section: "code" , kind: "choice" , cards: true , def: "on" , choices: [ "on" , "off" ] },
    // Whether families can choose the name on their tickets themselves. Staff
    // always can, on the Users screen.
    { path: "ticket.name_by_family" , section: "code" , kind: "choice" , cards: true , def: "off" , choices: [ "off" , "on" ] },
    // How QR codes look (look.js), which a preview shows.
    { path: "qr.center" , section: "qr" , kind: "choice" , cards: true , def: ClosetLook.DEFAULT.center , choices: ClosetLook.CENTERS },
    { path: "qr.picture" , when: [ "qr.center" , "picture" ] , section: "qr" , kind: "picture" , widest: 240 , def: ClosetLook.DEFAULT.picture , problem: "closet_setting_picture" , check: ( text ) => ClosetLook.validPicture( text ) },
    { path: "qr.dots" , section: "qr" , kind: "choice" , def: ClosetLook.DEFAULT.dots , choices: ClosetLook.DOTS },
    { path: "qr.color" , section: "qr" , kind: "color" , def: ClosetLook.DEFAULT.color , problem: "closet_setting_color" , check: ( text ) => ClosetLook.validColor( text ) },
    { path: "qr.corners" , section: "qr" , kind: "choice" , def: ClosetLook.DEFAULT.corners , choices: ClosetLook.CORNERS },
    { path: "qr.corner_color" , section: "qr" , kind: "color" , def: ClosetLook.DEFAULT.corner_color , problem: "closet_setting_color" , check: ( text ) => ClosetLook.validColor( text ) },
    { path: "qr.corner_dots" , section: "qr" , kind: "choice" , def: ClosetLook.DEFAULT.corner_dots , choices: ClosetLook.CORNER_DOTS },
    { path: "printer.printer_name" , section: "laptop" , kind: "text" , laptop: true , def: "" },
    { path: "printer.speed" , section: "laptop" , kind: "int" , laptop: true , def: 2 , low: 1 , high: 20 },
    { path: "printer.page_width" , section: "laptop" , kind: "float" , laptop: true , def: 4 , low: 1 , high: 20 },
    { path: "printer.page_height" , section: "laptop" , kind: "float" , laptop: true , def: 6 , low: 1 , high: 20 },
    { path: "station.name" , section: "laptop" , kind: "text" , laptop: true , def: "" },
  ],

  field( path ) {
    return this.fields.find( ( field ) => field.path === path ) || null;
  },

  // A record id takes no dots.
  idOf( path ) { return path.replaceAll( "." , "-" ); },
  ofId( id ) { return this.fields.find( ( field ) => !field.laptop && this.idOf( field.path ) === id ) || null; },

  // A value as a form sends it (text) or a record holds it, checked: the
  // value, or an error with code, path, low and high.
  read( path , raw ) {
    const field = this.field( path );
    const fail = ( code ) => ClosetRules.fail( code , { path: path , low: field && field.low , high: field && field.high } );
    if ( !field ) throw fail( "closet_setting_unknown" );
    const text = typeof raw === "string" ? ClosetText.trim( raw ) : null;
    let value;
    if ( field.kind === "int" || field.kind === "float" ) {
      value = text === null ? raw : /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test( text ) ? Number( text ) : NaN;
      const good = field.kind === "int" ? Number.isInteger( value ) : Number.isFinite( value );
      if ( !good || value < field.low || value > field.high ) throw fail( "closet_setting_" + field.kind );
    } else if ( field.kind === "choice" ) {
      value = text;
      if ( !field.choices.includes( value ) ) throw fail( "closet_setting_choice" );
    } else {
      value = text;
      if ( value === null || ( field.check && !field.check( value ) ) ) throw fail( field.problem || "closet_setting_text" );
    }
    return value;
  },

  // Every setting's value in effect. saved: Map of path -> value; one that no
  // longer passes reads as its default.
  values( saved ) {
    const values = {};
    this.fields.forEach( ( field ) => {
      values[ field.path ] = field.def;
      if ( !saved.has( field.path ) ) return;
      try { values[ field.path ] = this.read( field.path , saved.get( field.path ) ); } catch ( error ) { /* the default */ }
    } );
    return values;
  },

  // The allowance for one person, out of values().
  allowance( values ) {
    const at = ( name ) => values[ "balance." + name ];
    return {
      general: { total: at( "general.total" ) , tops: at( "general.tops" ) , bottoms: at( "general.bottoms" ) , dresses: at( "general.dresses" ) },
      shoes: at( "shoes" ),
      seasonals: at( "seasonals" ),
      accessories: at( "accessories" ),
    };
  },
};
