// Everything the closet holds, in memory and unlocked, and what the screens
// ask of it: by name, barcode, family or day, likely duplicates, and the
// lists.
//
// It is built whole from the offline copy whenever something changed, and
// never changed itself, so there is nothing here to fall out of step. A few
// hundred families and a few thousand visits take milliseconds.
//
// A visit of a family that was deleted, or has not arrived yet, is shown
// nowhere.

class ClosetIndex {
  // families and visits: rows as ClosetStore.list gives them, { id , data , at ,
  // pending , readable }. tallies: rows by day. values: ClosetSettings.values().
  constructor( { families = [] , visits = [] , tallies = [] , values = ClosetSettings.values( new Map() ) } ) {
    this.values = values;
    this.zone = values.time_zone;
    // Records that do not hold what they should.
    this.broken = 0;
    this.families = new Map();
    this.byCode = new Map();
    // A merged family's old id leads to the one that was kept, so a check-in
    // another laptop made meanwhile, offline, is still found.
    this.mergedInto = new Map();
    this.read( families , ( data ) => ClosetRules.family( data ) ).forEach( ( family ) => {
      family.name = ClosetRules.name( family.data );
      family.words = ClosetRules.searchWords( family.data );
      this.families.set( family.id , family );
      new Set( family.data.barcodes ).forEach( ( code ) => this.add( this.byCode , code , family ) );
      ( family.data.merged_from || [] ).forEach( ( id ) => this.mergedInto.set( id , family.id ) );
    } );

    this.visits = new Map();
    this.byFamily = new Map();
    this.byDay = new Map();
    // Every number a ticket was printed with, deleted families' too.
    this.printed = new Set();
    this.read( visits , ( data ) => ClosetRules.visit( data ) ).sort( ( a , b ) => ClosetRules.byTime( a , b ) ).forEach( ( visit ) => {
      if ( visit.data.ticket && visit.data.ticket.barcode ) this.printed.add( visit.data.ticket.barcode );
      const owner = this.ownerOf( visit.data.client_id );
      if ( !owner ) return;
      visit.data.client_id = owner;
      this.visits.set( visit.id , visit );
      this.add( this.byFamily , owner , visit );
      if ( ClosetRules.counts( visit ) ) this.add( this.byDay , visit.data.day , visit );
    } );

    this.tallies = new Map( this.read( tallies , ( data ) => ClosetRules.tally( data ) ).map( ( row ) => [ row.id , row.data ] ) );
  }

  read( rows , shape ) {
    const good = [];
    rows.forEach( ( row ) => {
      try { good.push( { ...row , data: shape( row.data ) } ); } catch ( error ) {
        if ( !error.code ) throw error;
        this.broken += 1;
      }
    } );
    return good;
  }

  add( map , key , value ) {
    if ( map.has( key ) ) map.get( key ).push( value );
    else map.set( key , [ value ] );
  }

  // The live family an id stands for, or "".
  ownerOf( id ) {
    const seen = new Set();
    while ( !this.families.has( id ) ) {
      if ( seen.has( id ) || !this.mergedInto.has( id ) ) return "";
      seen.add( id );
      id = this.mergedInto.get( id );
    }
    return id;
  }

  // ---- families -------------------------------------------------------------

  family( id ) {
    return this.families.get( this.ownerOf( id ) ) || null;
  }

  // More than one can hold a barcode, when cards are typed in by hand.
  byBarcode( code ) {
    return ( this.byCode.get( code ) || [] ).slice().sort( ( a , b ) => ClosetText.order( a.id , b.id ) );
  }

  // A ticket's QR code holds the family's barcode and the number of the
  // check-in, "9123456789-12". number is 0 for a plain barcode, which may have
  // a dash of its own: only what is no barcode itself is taken apart.
  ticketCode( code ) {
    const [ , barcode , number ] = /^(.+)-([1-9]\d{0,5})$/.exec( code ) || [];
    return barcode && !this.barcodeTaken( code ) && this.barcodeTaken( barcode ) ? { barcode: barcode , number: Number( number ) } : { barcode: code , number: 0 };
  }

  // The check-ins a ticket was printed for. Two laptops that were both offline
  // can give one family the same number.
  ticketVisits( { barcode , number } ) {
    if ( !number ) return [];
    return Array.from( this.visits.values() ).filter( ( { data: { ticket } } ) => ticket && ticket.number === number && ticket.barcode === barcode );
  }

  // The number of a family's next check-in. Those from before numbers were
  // given count too.
  nextNumber( id ) {
    const came = this.visitsOf( id ).filter( ( visit ) => ClosetRules.counts( visit ) );
    return came.reduce( ( most , { data: { ticket } } ) => Math.max( most , ClosetRules.whole( ticket && ticket.number ) ) , came.length ) + 1;
  }

  barcodeTaken( code ) {
    return this.byCode.has( code ) || this.printed.has( code );
  }

  // "pear" finds Pearson while it is being typed, and "pearsen" does with one
  // letter wrong.
  score( typed , word ) {
    if ( typed === word ) return 3;
    if ( word.startsWith( typed ) ) return 2;
    return Array.from( typed ).length >= 3 && ClosetText.distance( typed , word ) <= 1 ? 1 : 0;
  }

  // Families whose names match every typed word, the best first. limit 0: all.
  search( query , limit = 0 ) {
    const typed = ClosetText.words( ClosetText.fold( query ) );
    if ( !typed.length ) return [];
    const found = [];
    this.families.forEach( ( family ) => {
      const scores = typed.map( ( word ) => family.words.reduce( ( best , each ) => Math.max( best , this.score( word , each ) ) , 0 ) );
      if ( scores.every( Boolean ) ) found.push( { family: family , score: scores.reduce( ( sum , each ) => sum + each , 0 ) } );
    } );
    found.sort( ( a , b ) => b.score - a.score || ClosetText.order( a.family.name , b.family.name ) || ClosetText.order( a.family.id , b.family.id ) );
    return found.slice( 0 , limit || undefined ).map( ( each ) => each.family );
  }

  // Families that may be this one over again.
  similar( id ) {
    const target = this.family( id );
    return Array.from( this.families.values() ).filter( ( other ) => other !== target && Object.values( ClosetRules.compare( target.data , other.data , this.values.similarity_threshold ) ).some( Boolean ) );
  }

  // What two records are compared by, in the order it is shown. Only a name or
  // a birthday makes them one person: a household shares the rest, and would
  // join a mother and a daughter. A shared barcode does too when the names are
  // nearly the same, which finds a misspelled second registration.
  static traits( record ) {
    const { identity } = record;
    const clean = ( text ) => ClosetText.fold( ClosetText.trim( text ) );
    const first = clean( identity.first_name ) , last = clean( identity.last_name );
    const born = identity.date_of_birth;
    const number = clean( identity.address.street_number ) , street = ClosetText.fold( ClosetText.words( identity.address.street_name ).join( " " ) );
    const one = ( good , ...parts ) => ( good ? [ parts.join( "|" ) ] : [] );
    return {
      name: one( first && last , first , last ),
      birthday: one( first && born.year && born.month && born.day , first , born.year , ClosetText.fold( born.month ) , born.day ),
      barcode: Array.from( new Set( record.barcodes.filter( Boolean ) ) ),
      phone: one( ClosetText.trim( record.phone_number ) , ClosetText.trim( record.phone_number ) ),
      email: one( clean( record.email_address ) , clean( record.email_address ) ),
      address: one( number && street , number , street ),
    };
  }

  // Groups of records that look like one person registered more than once,
  // largest first: [ [ { family , reasons } ] ].
  duplicates() {
    const all = Array.from( this.families.values() );
    const traits = new Map( all.map( ( family ) => [ family , ClosetIndex.traits( family.data ) ] ) );
    const group = new Map( all.map( ( family ) => [ family , [ family ] ] ) );
    const join = ( a , b ) => {
      const into = group.get( a ) , from = group.get( b );
      if ( into === from ) return;
      from.forEach( ( family ) => { into.push( family ); group.set( family , into ); } );
    };
    [ "name" , "birthday" ].forEach( ( trait ) => {
      const first = new Map();
      all.forEach( ( family ) => traits.get( family )[ trait ].forEach( ( key ) => {
        if ( first.has( key ) ) join( first.get( key ) , family );
        else first.set( key , family );
      } ) );
    } );
    this.byCode.forEach( ( holders , code ) => {
      if ( code === "" ) return;
      holders.forEach( ( a , at ) => holders.slice( at + 1 ).forEach( ( b ) => {
        if ( ClosetRules.namesAlike( a.data , b.data , this.values.similarity_threshold ) ) join( a , b );
      } ) );
    } );
    const byName = ( a , b ) => ClosetText.order( a.family.name , b.family.name ) || ClosetText.order( a.family.id , b.family.id );
    return Array.from( new Set( group.values() ) ).filter( ( members ) => members.length > 1 ).map( ( members ) => {
      const shared = ( family , trait ) => traits.get( family )[ trait ].some( ( key ) => members.some( ( other ) => other !== family && traits.get( other )[ trait ].includes( key ) ) );
      return members.map( ( family ) => ( { family: family , reasons: Object.keys( traits.get( family ) ).filter( ( trait ) => shared( family , trait ) ) } ) ).sort( byName );
    } ).sort( ( a , b ) => b.length - a.length || byName( a[ 0 ] , b[ 0 ] ) );
  }

  // Every barcode of every family, the newest first and those without a date
  // last. From before dates were kept, the date is estimated: the first ticket
  // it was printed on, or when the family registered.
  barcodeRows() {
    const rows = [];
    this.families.forEach( ( family ) => {
      const { data } = family;
      family.data.barcodes.forEach( ( code ) => {
        const known = data.barcode_assigned && data.barcode_assigned[ code ];
        const ticket = known ? null : this.visitsOf( family.id ).find( ( visit ) => visit.data.ticket && visit.data.ticket.barcode === code );
        const earlier = ticket && ( !data.created_at || Date.parse( ticket.data.at ) < Date.parse( data.created_at ) );
        rows.push( {
          barcode: code , client_id: family.id , name: family.name,
          assigned_at: known || ( earlier ? ticket.data.at : data.created_at ) , estimated: !known,
          owners: this.byCode.get( code ).length,
        } );
      } );
    } );
    const at = ( row ) => ( row.assigned_at ? Date.parse( row.assigned_at ) : -Infinity );
    return rows.sort( ( a , b ) => ( at( a ) === at( b ) ? 0 : at( b ) - at( a ) ) || ClosetText.order( a.barcode , b.barcode ) || ClosetText.order( a.client_id , b.client_id ) );
  }

  // ---- visits ---------------------------------------------------------------

  // A family's whole history, refused visits too, oldest first.
  visitsOf( id ) {
    return this.byFamily.get( this.ownerOf( id ) ) || [];
  }

  visit( id ) {
    return this.visits.get( id ) || null;
  }

  // Each family's first visit that counts: family id -> visit id.
  firstVisits( ids ) {
    const firsts = {};
    ids.forEach( ( id ) => {
      const first = this.visitsOf( id ).find( ( visit ) => ClosetRules.counts( visit ) );
      if ( first ) firsts[ id ] = first.id;
    } );
    return firsts;
  }

  // One day's visits that count, oldest first.
  day( day ) {
    return this.byDay.get( day ) || [];
  }

  days() {
    return ClosetRules.dayTotals( Array.from( this.visits.values() ) , this.tallies );
  }

  tally( day ) {
    return this.tallies.get( day ) || { shopped_for: 0 , note: "" };
  }

  // Every family that has been here, the latest visit first. limit 0: all.
  recent( limit = 0 ) {
    const rows = [];
    this.byFamily.forEach( ( history , id ) => {
      const last = ClosetRules.lastVisit( history );
      if ( last ) rows.push( { family: this.families.get( id ) , last: last } );
    } );
    rows.sort( ( a , b ) => Date.parse( b.last.data.at ) - Date.parse( a.last.data.at ) || ClosetText.order( a.family.id , b.family.id ) );
    return rows.slice( 0 , limit || undefined );
  }

  // Whether a family may come again, and what it may take.
  standing( id , now ) {
    const history = this.visitsOf( id );
    const days = this.values.check_in_cooloff_days;
    return {
      outcome: ClosetRules.cooloff( history , now , days , this.zone ),
      balance: ClosetRules.balance( history , this.family( id ).data.family_size , ClosetSettings.allowance( this.values ) , now , days , this.zone ),
    };
  }

  // ---- for the screens ------------------------------------------------------

  // One visit as the screens show it.
  checkInView( visit ) {
    const { data } = visit;
    const shopping = { shopping_for: data.shopping_for , guests: data.guests };
    ClosetRules.ITEMS.forEach( ( item ) => { shopping[ item ] = data.items[ item ] || 0; } );
    ClosetRules.PEOPLE.forEach( ( kind ) => { shopping[ kind ] = data.people[ kind ] || 0; } );
    return {
      uuid: data.client_id,
      name: data.name,
      ULID: visit.id,
      date: ClosetDays.label( data.day ),
      time: ClosetDays.timeText( data.at , this.zone ),
      // Imported visits have the first app's kinds.
      type: data.legacy_type || data.kind,
      result: ClosetRules.counts( visit ),
      time_remaining: data.time_remaining_ms || 0,
      shopping: shopping,
      ...( data.station ? { station: data.station } : {} ),
      ...( data.ticket && data.ticket.number ? { number: data.ticket.number } : {} ),
    };
  }

  // A family with all that is worked out from its visits.
  familyView( id , now ) {
    const family = this.family( id );
    const { data } = family;
    const { outcome , balance } = this.standing( family.id , now );
    const history = this.visitsOf( family.id );
    const came = history.filter( ( visit ) => ClosetRules.counts( visit ) ).map( ( visit ) => this.checkInView( visit ) );
    const last = came[ came.length - 1 ];
    const { created_at , ...record } = data;
    const modified = family.at ? new Date( family.at ).toISOString() : "";
    return {
      ...record,
      uuid: family.id,
      username: ClosetRules.username( data ),
      name_string: family.name,
      search_string: ClosetText.lower( family.name ),
      spanish: data.language === "es",
      created_date: ClosetDays.dateText( created_at , this.zone ),
      created_time: ClosetDays.timeText( created_at , this.zone ),
      modified_date: ClosetDays.dateText( modified , this.zone ),
      modified_time: ClosetDays.timeText( modified , this.zone ),
      balance: balance,
      allowed_to_checkin: outcome.allowed,
      time_remaining: outcome.time_remaining_ms,
      ...( last ? { last_check_in_date: last.date , last_check_in_time: last.time } : {} ),
      check_ins: came,
      failed_check_ins: history.filter( ( visit ) => !ClosetRules.counts( visit ) ).map( ( visit ) => this.checkInView( visit ) ),
      total_guests_admitted: came.reduce( ( sum , each ) => sum + each.shopping.guests , 0 ),
      check_in_count: came.length,
    };
  }

  // One row of a list of families.
  summary( family ) {
    const came = this.visitsOf( family.id ).filter( ( visit ) => ClosetRules.counts( visit ) );
    const last = came[ came.length - 1 ];
    return {
      uuid: family.id,
      username: ClosetRules.username( family.data ),
      name_string: family.name,
      barcodes: family.data.barcodes,
      verified: family.data.verified,
      last_check_in_date: last ? ClosetDays.label( last.data.day ) : "",
      ...( last ? { last_check_in_time: ClosetDays.timeText( last.data.at , this.zone ) } : {} ),
      check_in_count: came.length,
    };
  }

  // One row of the history.
  dayRow( total ) {
    return { date: ClosetDays.label( total.day ) , count: total.count , shopped_for: total.shopped_for , manual_shopped_for: total.manual_shopped_for };
  }
}
