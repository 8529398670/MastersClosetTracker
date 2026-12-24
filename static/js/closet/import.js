// Bringing families, check-ins or a full closet copy back in (import_page.js
// is the screen). Reading a file only makes a plan, which the screen shows;
// nothing is saved until run() gets the steps of that plan.
//
// Nothing is ever deleted: a record, person or barcode that the file lacks
// stays, and an empty cell leaves what is there. Reading the same file twice,
// or again after it stopped half way, changes nothing the second time: each
// new record's id comes from the file.
//
// A plan is { added , changed , same , asks , left , ... }. asks are the rows
// someone has to decide about, each { key , options , choice }; left are those
// that will not be saved, each { where , name , reason , more }.
//
// A step is { collection , id , change }, change as ClosetStore.swap takes it.
// It works from the record as it is by then, not as it was when the plan was
// made, so what another laptop saved meanwhile is kept.

const ClosetImport = {
  SKIP: "skip",
  ADD: "add",

  fail( code , more ) {
    return Object.assign( new Error( code ) , { code: code } , more );
  },

  // ---- reading cells --------------------------------------------------------

  // As one line, the way two texts are compared: a spreadsheet changes line
  // ends and drops what XML cannot hold.
  line( cell ) {
    return String( cell === undefined || cell === null ? "" : cell ).replace( /[\p{White_Space}\p{Cc}]+/gu , " " ).trim();
  },

  heading( cell ) {
    return this.line( cell ).toLowerCase().replace( /[^a-z0-9]+/g , "" );
  },

  // The sheet's rows as { number , sheet , get( header ) }, or null when one
  // of the headers needed is not in its first rows. unknown: the headers that
  // are none of known.
  table( sheet , needed , known ) {
    const want = needed.map( ( header ) => this.heading( header ) );
    const top = sheet.rows.slice( 0 , 20 ).findIndex( ( row ) => want.every( ( name ) => row.cells.some( ( cell ) => this.heading( cell ) === name ) ) );
    if ( top < 0 ) return null;
    const places = new Map();
    sheet.rows[ top ].cells.forEach( ( cell , at ) => { if ( !places.has( this.heading( cell ) ) ) places.set( this.heading( cell ) , at ); } );
    const familiar = new Set( known.map( ( header ) => this.heading( header ) ) );
    return {
      unknown: sheet.rows[ top ].cells.map( ( cell ) => this.line( cell ) ).filter( ( cell ) => cell !== "" && !cell.startsWith( "Generated " ) && !familiar.has( this.heading( cell ) ) ),
      rows: sheet.rows.slice( top + 1 ).filter( ( row ) => row.cells.some( ( cell ) => this.line( cell ) !== "" ) ).map( ( row ) => ( {
        number: row.number,
        sheet: sheet.name,
        get: ( header ) => {
          const cell = row.cells[ places.get( this.heading( header ) ) ];
          return cell === undefined || this.line( cell ) === "" ? "" : cell;
        },
      } ) ),
    };
  },

  // What a filled cell says, for a column of ClosetExport's. An error names the
  // column.
  parse( column , cell ) {
    const text = this.line( cell );
    const bad = () => this.fail( "import_cell" , { column: column.header , text: text } );
    const whole = ( low , high ) => {
      const number = typeof cell === "number" ? cell : /^\d+$/.test( text ) ? Number( text ) : NaN;
      if ( !Number.isInteger( number ) || number < low || number > high ) throw bad();
      return number;
    };
    switch ( column.kind ) {
      case "yes": {
        if ( /^(yes|y|true|1|x)$/i.test( text ) ) return true;
        if ( /^(no|n|false|0)$/i.test( text ) ) return false;
        throw bad();
      }
      // Excel takes the zeros off a zip that it thinks is a number.
      case "zip": return typeof cell === "number" ? text.padStart( 5 , "0" ) : text;
      case "codes": {
        const codes = text.split( /[,;]/ ).map( ( code ) => code.trim() ).filter( Boolean );
        // "9.12E+09": Excel has lost the rest of the digits.
        if ( codes.some( ( code ) => /^\d(\.\d+)?E\+?\d+$/i.test( code ) || code.length > 64 ) ) throw bad();
        return codes;
      }
      case "day": return whole( 1 , 31 );
      case "year": return whole( 1850 , 2200 );
      case "size": return whole( 1 , 1000 );
      case "age": return whole( 0 , 130 );
      case "language": {
        const found = ClosetLanguages.list.find( ( { code , name } ) => [ code , name , name.split( " (" )[ 0 ] ].some( ( each ) => ClosetText.fold( each ) === ClosetText.fold( text ) ) );
        if ( !found ) throw bad();
        return found.code;
      }
      case "ticket_name": {
        const choice = text.toLowerCase();
        if ( !ClosetSettings.field( "ticket.name" ).choices.includes( choice ) ) throw bad();
        return choice;
      }
      case "sex": {
        const sex = { m: "male" , boy: "male" , man: "male" , f: "female" , girl: "female" , woman: "female" , male: "male" , female: "female" }[ text.toLowerCase() ];
        if ( !sex ) throw bad();
        return sex;
      }
      default: return text;
    }
  },

  at( record , path ) {
    return path.split( "." ).reduce( ( held , name ) => ( held === undefined || held === null ? undefined : held[ name ] ) , record );
  },

  set( record , path , value ) {
    const names = path.split( "." ) , last = names.pop();
    names.reduce( ( held , name ) => ( held[ name ] = held[ name ] || {} ) , record )[ last ] = value;
  },

  // The same 22 letters and numbers for the same parts, as an id.
  async idFrom( ...parts ) {
    const sum = await crypto.subtle.digest( "SHA-256" , new TextEncoder().encode( "closet import\n" + parts.join( "\n" ) ) );
    return DocsCrypto.b64( new Uint8Array( sum ).slice( 0 , 16 ) ).replace( /=+$/ , "" ).replaceAll( "+" , "-" ).replaceAll( "/" , "_" );
  },

  where( row ) {
    return { sheet: row.sheet , number: row.number };
  },

  // ---- families -------------------------------------------------------------

  // The cells of columns that are filled, as [ column , cell ]. Every one is
  // checked here, but for what may stand as it was exported (edit).
  cells( row , columns ) {
    return columns.filter( ( column ) => column.kind !== "id" ).map( ( column ) => [ column , row.get( column.header ) ] ).filter( ( [ , cell ] ) => cell !== "" );
  },

  // Writes the cells into record, but those that say what it already holds:
  // a value this code would not take, from before there were rules, is then no
  // mistake in the file.
  edit( record , cells , zone ) {
    cells.forEach( ( [ column , cell ] ) => {
      if ( this.line( ClosetExport.cell( column , record , zone ) ) === this.line( cell ) ) return;
      const value = this.parse( column , cell );
      if ( column.kind !== "codes" ) return this.set( record , column.path , value );
      record.barcodes = Array.from( new Set( [ ...record.barcodes , ...value ] ) );
    } );
    return record;
  },

  // people: rows of the people's sheet for one list. A number is the person's
  // place; one without a number is new, unless such a person is there already.
  editPeople( list , people , zone ) {
    const now = structuredClone( list );
    const taken = new Set();
    const numbered = people.filter( ( each ) => each.number > 0 && each.number <= list.length && !taken.has( each.number ) && taken.add( each.number ) );
    numbered.forEach( ( each ) => this.edit( now[ each.number - 1 ] , each.cells , zone ) );
    people.filter( ( each ) => !numbered.includes( each ) ).forEach( ( { cells } ) => {
      const fresh = this.edit( ClosetRules.person( { age: -1 } ) , cells , zone );
      const same = now.findIndex( ( person , at ) => !taken.has( at + 1 ) && cells.every( ( [ column ] ) => DocsSync.same( this.at( person , column.path ) , this.at( fresh , column.path ) ) ) );
      taken.add( same < 0 ? now.push( fresh ) : same + 1 );
    } );
    return now;
  },

  // A family with what a row says. reading: { cells , people }.
  draft( reading , family , zone ) {
    const record = structuredClone( family );
    // When a family registered is only for one that is not there yet.
    this.edit( record , reading.cells.filter( ( [ column ] ) => column.kind !== "time" ) , zone );
    Object.keys( ClosetExport.ROLES ).forEach( ( list ) => {
      record[ list ] = this.editPeople( record[ list ] , reading.people.filter( ( each ) => each.list === list ) , zone );
    } );
    return record;
  },

  // What a row makes of a family: the record, or null when it says nothing new.
  updated( reading , family , about , zone ) {
    const edited = this.draft( reading , family , zone );
    if ( DocsSync.same( edited , family ) ) return null;
    const ready = ClosetRules.prepare( edited , family , about );
    if ( Object.keys( ClosetExport.ROLES ).some( ( list ) => ready[ list ].length < edited[ list ].length ) ) throw this.fail( "import_size" );
    return DocsSync.same( ready , family ) ? null : ready;
  },

  // What differs between two families, for the preview: [ { header , from , to } ].
  differences( before , after , zone ) {
    const found = ClosetExport.FAMILY_COLUMNS.filter( ( column ) => column.path ).map( ( column ) => ( { header: column.header , from: String( ClosetExport.cell( column , before , zone ) ) , to: String( ClosetExport.cell( column , after , zone ) ) } ) );
    const people = ( list ) => list.map( ( person ) => [ person.first_name , person.last_name , person.age >= 0 ? person.age : "?" , person.sex , person.spouse ? "spouse" : "" ].filter( ( part ) => part !== "" ).join( " " ) ).join( ", " );
    Object.entries( ClosetExport.ROLES ).forEach( ( [ list , role ] ) => found.push( { header: role , from: people( before[ list ] ) , to: people( after[ list ] ) } ) );
    return found.filter( ( { from , to } ) => from !== to );
  },

  async families( sheets , desk ) {
    const { index } = desk , { zone } = index , about = desk.about();
    const headers = ( columns ) => columns.map( ( column ) => column.header );
    const person_headers = ClosetExport.PERSON_HEADERS.concat( headers( ClosetExport.PERSON_COLUMNS ) );
    const people = sheets.map( ( sheet ) => this.table( sheet , [ "Role" , "First Name" ] , person_headers ) ).find( Boolean );
    const table = sheets.map( ( sheet ) => ( this.table( sheet , [ "Role" ] , [] ) ? null : this.table( sheet , [ "First Name" , "Last Name" ] , headers( ClosetExport.FAMILY_COLUMNS ) ) ) ).find( Boolean );
    if ( !table ) throw this.fail( "import_no_families" );
    const plan = { kind: "families" , added: [] , changed: [] , same: 0 , asks: [] , left: [] , unknown: table.unknown.concat( people ? people.unknown : [] ) };
    const minted = new Set();

    const readings = [];
    table.rows.forEach( ( row ) => {
      const name = [ "First Name" , "Middle Name" , "Last Name" ].map( ( header ) => this.line( row.get( header ) ) ).filter( Boolean ).join( " " );
      readings.push( { where: this.where( row ) , id: this.line( row.get( "Client ID" ) ) , name: name , first: this.line( row.get( "First Name" ) ) , last: this.line( row.get( "Last Name" ) ) , cells: this.cells( row , ClosetExport.FAMILY_COLUMNS ) , registered: row.get( "Registered" ) , people: [] } );
    } );
    ( people ? people.rows : [] ).forEach( ( row ) => {
      const id = this.line( row.get( "Client ID" ) ) , name = this.line( row.get( "Family" ) ) , role = this.line( row.get( "Role" ) ).toLowerCase();
      const owners = readings.filter( ( each ) => ( id ? each.id === id : name !== "" && ClosetText.fold( each.name ) === ClosetText.fold( name ) ) );
      const [ list ] = Object.entries( ClosetExport.ROLES ).find( ( [ , each ] ) => each.toLowerCase() === role ) || [];
      const left = ( reason , more ) => plan.left.push( { where: this.where( row ) , name: name , reason: reason , more: more } );
      if ( owners.length !== 1 ) return left( "import_person_family" );
      if ( !list ) return left( "import_cell" , { column: "Role" , text: this.line( row.get( "Role" ) ) } );
      owners[ 0 ].people.push( { list: list , number: Number( row.get( "Number" ) ) || 0 , cells: this.cells( row , ClosetExport.PERSON_COLUMNS ) } );
    } );

    const seen = new Set() , words = this.wordsOf( index );
    for ( const [ at , reading ] of readings.entries() ) {
      // So that the page does not stand still.
      if ( at % 25 === 24 ) await new Promise( ( resolve ) => setTimeout( resolve ) );
      const left = ( reason , more ) => plan.left.push( { where: reading.where , name: reading.name , reason: reason , more: more } );
      try {
        if ( reading.id && !DocsCrypto.validDocId( reading.id ) ) { left( "import_cell" , { column: "Client ID" , text: reading.id } ); continue; }
        if ( !reading.id && reading.name === "" ) { left( "import_no_name" ); continue; }
        const id = reading.id || await this.idFrom( "family" , ...reading.cells.filter( ( [ column ] ) => column.kind !== "time" ).map( ( [ column , cell ] ) => column.header + "=" + this.line( cell ) ) );
        const blank = ClosetRules.family( { created_at: this.registered( reading.registered , zone ) || about.now } );
        const target = this.familyFor( id , reading , index );
        if ( target.reason ) { left( target.reason , target.more ); continue; }
        if ( target.family ) {
          if ( seen.has( target.family.id ) ) { left( "import_twice" ); continue; }
          seen.add( target.family.id );
          const after = this.updated( reading , target.family.data , about , zone );
          if ( after ) plan.changed.push( { key: String( plan.changed.length ) , reading: reading , id: target.family.id , name: target.family.name , differences: this.differences( target.family.data , after , zone ) } );
          else plan.same += 1;
          continue;
        }
        if ( reading.name === "" ) { left( "import_no_name" ); continue; }
        if ( seen.has( id ) ) { left( "import_twice" ); continue; }
        seen.add( id );
        const draft = this.draft( reading , blank , zone );
        // The same number each time the file is read.
        if ( !draft.barcodes.length ) draft.barcodes = [ await ClosetRules.derivedBarcode( id , ( code ) => minted.has( code ) || index.barcodeTaken( code ) ) ];
        draft.barcodes.forEach( ( code ) => minted.add( code ) );
        const record = ClosetRules.prepare( draft , null , about );
        if ( Object.keys( ClosetExport.ROLES ).some( ( list ) => record[ list ].length < draft[ list ].length ) ) throw this.fail( "import_size" );
        const fresh = { id: id , name: ClosetRules.name( record ) , record: record , where: reading.where , codes: record.barcodes };
        const alike = this.alike( record , index , target.holders , words );
        if ( !alike.length ) plan.added.push( fresh );
        else plan.asks.push( { ...fresh , key: String( plan.asks.length ) , reading: reading , choice: this.SKIP , options: alike } );
      } catch ( error ) {
        if ( !error.code ) throw error;
        left( error.code , error );
      }
    }
    return plan;
  },

  // The family a row is about: { family }, { holders } when it is none of them
  // for certain, or { reason } when it must not be saved.
  familyFor( id , reading , index ) {
    if ( index.families.has( id ) ) return { family: index.families.get( id ) };
    // Adding it again would take its visits away from the one it became.
    if ( index.ownerOf( id ) ) return { reason: "import_merged" , more: { family: index.family( id ).name } };
    const codes = reading.cells.filter( ( [ column ] ) => column.kind === "codes" ).flatMap( ( [ column , cell ] ) => this.parse( column , cell ) );
    const holders = Array.from( new Set( codes.flatMap( ( code ) => index.byBarcode( code ) ) ) );
    if ( reading.id || holders.length !== 1 ) return { holders: holders };
    // One household can share a card, so the name has to be the same one too.
    const named = { identity: { first_name: reading.first , last_name: reading.last } };
    const alike = reading.name === "" || ClosetRules.namesAlike( named , holders[ 0 ].data , Math.max( index.values.similarity_threshold , 1 ) );
    return alike ? { family: holders[ 0 ] } : { holders: holders };
  },

  // The families a new one may be over again, the likeliest first. words: what
  // wordsOf answered for index.
  alike( record , index , holders , words ) {
    const { similarity_threshold: threshold } = index.values;
    const likely = new Set( holders );
    const add = ( families ) => families.forEach( ( family ) => likely.add( family ) );
    // Only these can come out alike below. Comparing every family with every
    // row would take minutes.
    const near = ( field ) => {
      const text = this.WORDS[ field ]( record );
      if ( text === "" ) return new Set();
      // Many rows share a first name or a street.
      if ( !words.near[ field ].has( text ) ) {
        const found = new Set() , letters = Array.from( text );
        words[ field ].forEach( ( { letters: other , families } ) => { if ( this.within( letters , other , threshold ) ) families.forEach( ( family ) => found.add( family ) ); } );
        words.near[ field ].set( text , found );
      }
      return words.near[ field ].get( text );
    };
    const both = ( a , b ) => add( Array.from( a ).filter( ( family ) => b.has( family ) ) );
    both( near( "first" ) , near( "last" ) );
    both( near( "number" ) , near( "street" ) );
    add( near( "email" ) );
    add( words.phone.get( record.phone_number ) || [] );
    add( words.birthday.get( this.birthday( record ) ) || [] );
    record.barcodes.forEach( ( code ) => add( index.byBarcode( code ) ) );
    const found = Array.from( likely ).map( ( family ) => ( {
      family: family,
      reasons: Object.entries( ClosetRules.compare( record , family.data , threshold ) ).filter( ( [ , same ] ) => same ).map( ( [ reason ] ) => reason ),
    } ) ).filter( ( each ) => each.reasons.length || holders.includes( each.family ) );
    const first = ( each ) => ( each.reasons.includes( "name" ) ? 2 : 0 ) + ( each.reasons.includes( "barcode" ) ? 1 : 0 );
    return found.sort( ( a , b ) => first( b ) - first( a ) || b.reasons.length - a.reasons.length || ClosetText.order( a.family.name , b.family.name ) ).slice( 0 , 8 );
  },

  // Whether ClosetText.distance( a , b ) < threshold, for letters in arrays. It
  // stops as soon as that cannot be any more.
  within( a , b , threshold ) {
    if ( Math.abs( a.length - b.length ) >= threshold ) return false;
    let before = b.map( ( _ , at ) => at + 1 );
    before.unshift( 0 );
    for ( let i = 0; i < a.length; i++ ) {
      const now = [ i + 1 ];
      let least = i + 1;
      for ( let j = 0; j < b.length; j++ ) {
        const here = Math.min( before[ j + 1 ] + 1 , now[ j ] + 1 , before[ j ] + ( a[ i ] === b[ j ] ? 0 : 1 ) );
        now.push( here );
        if ( here < least ) least = here;
      }
      if ( least >= threshold ) return false;
      before = now;
    }
    return before[ b.length ] < threshold;
  },

  // What ClosetRules.compare looks at with some letters wrong.
  WORDS: {
    first: ( { identity } ) => ClosetText.fold( identity.first_name ),
    last: ( { identity } ) => ClosetText.fold( identity.last_name ),
    number: ( { identity } ) => ClosetText.fold( identity.address.street_number ),
    street: ( { identity } ) => ClosetText.fold( identity.address.street_name ),
    email: ( { email_address } ) => ClosetText.fold( email_address ),
  },

  birthday( { identity: { date_of_birth: born } } ) {
    return born.year && born.month && born.day ? [ born.year , born.month , born.day ].join( " " ) : "";
  },

  // Each of those -> { letters , families } that have it, and near: the ones
  // alike found so far.
  wordsOf( index ) {
    const words = { phone: new Map() , birthday: new Map() , near: {} };
    Object.keys( this.WORDS ).forEach( ( field ) => {
      words[ field ] = new Map();
      words.near[ field ] = new Map();
    } );
    index.families.forEach( ( family ) => {
      const add = ( field , text ) => { if ( text !== "" ) index.add( words[ field ] , text , family ); };
      Object.entries( this.WORDS ).forEach( ( [ field , of ] ) => {
        const text = of( family.data );
        if ( text === "" ) return;
        if ( !words[ field ].has( text ) ) words[ field ].set( text , { letters: Array.from( text ) , families: [] } );
        words[ field ].get( text ).families.push( family );
      } );
      add( "phone" , family.data.phone_number );
      add( "birthday" , this.birthday( family.data ) );
    } );
    return words;
  },

  // When a family registered, from the cell ClosetDays.minuteText wrote or one
  // with a date.
  registered( cell , zone ) {
    if ( cell === "" ) return "";
    const [ first , ...rest ] = typeof cell === "number" ? [ cell ] : this.line( cell ).split( " " );
    const day = SheetReader.day( first );
    const time = typeof cell === "number" ? SheetReader.time( cell ) : rest.length ? SheetReader.time( rest.join( " " ) ) : "12:00:00";
    if ( !day || !time ) throw this.fail( "import_cell" , { column: "Registered" , text: this.line( cell ) } );
    return this.moment( day , time , zone );
  },

  // A day and a time on the closet's clock, as the time they were.
  moment( day , time , zone ) {
    const wall = Date.parse( day + "T" + time + "Z" );
    // The clocks may have changed between the guess and the real time.
    const guess = wall - ClosetDays.offset( wall , zone );
    return new Date( wall - ClosetDays.offset( guess , zone ) ).toISOString();
  },

  // What choosing a family for a row would change there.
  preview( ask , choice , desk ) {
    const family = desk.index.families.get( choice );
    const after = family && this.updated( ask.reading , family.data , desk.about() , desk.index.zone );
    return after ? this.differences( family.data , after , desk.index.zone ) : [];
  },

  familySteps( plan , desk ) {
    const { zone } = desk.index;
    const add = ( { id , record } ) => ( { collection: "clients" , id: id , change: ( now ) => ( now === null ? record : undefined ) } );
    const update = ( id , reading ) => ( { collection: "clients" , id: id , change: ( now ) => {
      // Deleted since: it stays so.
      if ( now === null ) return undefined;
      return this.updated( reading , ClosetRules.family( now ) , desk.about() , zone ) || undefined;
    } } );
    return [
      ...plan.added.map( add ),
      ...plan.changed.map( ( { id , reading } ) => update( id , reading ) ),
      ...plan.asks.filter( ( ask ) => ask.choice !== this.SKIP ).map( ( ask ) => ( ask.choice === this.ADD ? add( ask ) : update( ask.choice , ask.reading ) ) ),
    ];
  },

  // ---- check-ins ------------------------------------------------------------

  COUNTS: [ [ "Shopping For" , "shopping_for" ] , [ "Guests" , "guests" ] ],
  ITEMS: [ [ "Tops" , "tops" ] , [ "Bottoms" , "bottoms" ] , [ "Dresses" , "dresses" ] , [ "Shoes" , "shoes" ] , [ "Seasonals" , "seasonals" ] , [ "Accessories" , "accessories" ] ],
  PEOPLE: [ [ "Boys" , "boys" ] , [ "Girls" , "girls" ] , [ "Men" , "men" ] , [ "Women" , "women" ] ],

  // The day a sheet or a file is named for: 27JUN2026, or "".
  dayIn( name ) {
    const found = /\d{4}-\d{2}-\d{2}|\d{2}[a-z]{3}\d{4}/i.exec( name );
    return found ? ClosetDays.parse( found[ 0 ] ) : "";
  },

  async checkIns( sheets , desk ) {
    const { index } = desk , { zone } = index;
    const plan = { kind: "check_ins" , added: [] , changed: [] , same: 0 , asks: [] , left: [] , tallies: [] , unknown: [] };
    const tables = sheets.map( ( sheet ) => this.table( sheet , [ "Name" , "Time" ] , [ ...ClosetExport.DAY_HEADERS , "Date" ] ) ).filter( Boolean );
    if ( !tables.length ) throw this.fail( "import_no_check_ins" );
    plan.unknown = Array.from( new Set( tables.flatMap( ( table ) => table.unknown ) ) );
    const names = new Map();
    index.families.forEach( ( family ) => index.add( names , ClosetText.fold( family.name ) , family ) );
    const asks = new Map() , seen = new Set();
    for ( const row of tables.flatMap( ( table ) => table.rows ) ) {
      const name = this.line( row.get( "Name" ) );
      const left = ( reason , more ) => plan.left.push( { where: this.where( row ) , name: name , reason: reason , more: more } );
      try {
        const given = this.line( row.get( "Visit ID" ) ) , client = this.line( row.get( "Client ID" ) );
        if ( given && !DocsCrypto.validDocId( given ) ) { left( "import_cell" , { column: "Visit ID" , text: given } ); continue; }
        if ( given && index.visits.has( given ) ) { plan.same += 1; continue; }
        const visit = this.visit( row , name , zone );
        const id = given || await this.idFrom( "visit" , client || ClosetText.fold( name ) , visit.day , visit.at );
        if ( seen.has( id ) ) { left( "import_twice" ); continue; }
        seen.add( id );
        const entry = { id: id , given: given !== "" , visit: visit , name: name , where: this.where( row ) };
        const known = client ? index.family( client ) : null;
        const holders = known ? [ known ] : names.get( ClosetText.fold( name ) ) || [];
        if ( holders.length === 1 ) this.place( plan , entry , holders[ 0 ] , index );
        else {
          // One answer for everything the file has of a family.
          const key = client + "\n" + ClosetText.fold( name );
          if ( !asks.has( key ) ) asks.set( key , { key: String( asks.size ) , name: name , choice: this.SKIP , entries: [] , options: this.namesakes( name , holders , index ) } );
          asks.get( key ).entries.push( entry );
        }
      } catch ( error ) {
        if ( !error.code ) throw error;
        left( error.code , error );
      }
    }
    plan.asks = Array.from( asks.values() );
    this.tallies( sheets , index , plan );
    return plan;
  },

  // A visit to be added to a family, unless it is there. One without an id is
  // taken for the same when the family came that day.
  place( plan , entry , family , index ) {
    if ( !entry.given && index.visitsOf( family.id ).some( ( { data } ) => data.day === entry.visit.day ) ) plan.same += 1;
    else plan.added.push( { ...entry , family: family.id , name: family.name } );
  },

  namesakes( name , holders , index ) {
    const found = holders.length ? holders : index.search( name , 8 );
    return found.map( ( family ) => ( { family: family , reasons: [] } ) );
  },

  visit( row , name , zone ) {
    const read = ( header , parse ) => {
      const cell = row.get( header ) , value = cell === "" ? "" : parse( cell );
      if ( value === "" ) throw this.fail( "import_cell" , { column: header , text: this.line( cell ) } );
      return value;
    };
    const day = row.get( "Date" ) === "" ? this.dayIn( row.sheet ) : read( "Date" , ( cell ) => SheetReader.day( cell ) );
    if ( !day ) throw this.fail( "import_no_day" );
    if ( name === "" ) throw this.fail( "import_no_name" );
    const at = this.moment( day , read( "Time" , ( cell ) => SheetReader.time( cell ) ) , zone );
    const counts = ( columns ) => Object.fromEntries( columns.map( ( [ header , field ] ) => {
      const cell = row.get( header );
      return [ field , cell === "" ? 0 : this.count( header , cell ) ];
    } ) );
    const type = this.line( row.get( "Type" ) ) || ClosetRules.NORMAL;
    const plain = [ ClosetRules.NORMAL , ClosetRules.DENIED ].includes( type );
    const station = this.line( row.get( "Station" ) );
    const { dresses , ...items } = counts( this.ITEMS );
    return {
      name: name , at: at , day: day , kind: plain ? type : ClosetRules.NORMAL,
      ...counts( this.COUNTS ),
      items: dresses ? { ...items , dresses: dresses } : items,
      people: counts( this.PEOPLE ),
      ...( plain ? {} : { legacy_type: type } ),
      ...( station ? { station: station } : {} ),
    };
  },

  count( header , cell ) {
    const number = typeof cell === "number" ? cell : /^\d+$/.test( this.line( cell ) ) ? Number( this.line( cell ) ) : NaN;
    if ( !Number.isInteger( number ) || number < 0 || number > 100000 ) throw this.fail( "import_cell" , { column: header , text: this.line( cell ) } );
    return number;
  },

  // People served on paper, for days that have no count of them here.
  tallies( sheets , index , plan ) {
    const table = sheets.map( ( sheet ) => this.table( sheet , [ "Date" , "Manual (People)" ] , [] ) ).find( Boolean );
    ( table ? table.rows : [] ).forEach( ( row ) => {
      const day = SheetReader.day( row.get( "Date" ) ) , cell = row.get( "Manual (People)" );
      if ( !day || cell === "" || index.tally( day ).shopped_for > 0 ) return;
      try {
        const count = this.count( "Manual (People)" , cell );
        if ( count ) plan.tallies.push( { day: day , count: count } );
      } catch ( error ) {
        plan.left.push( { where: this.where( row ) , name: ClosetDays.label( day ) , reason: error.code , more: error } );
      }
    } );
  },

  checkInSteps( plan , desk ) {
    const placed = { same: 0 , added: plan.added.slice() };
    plan.asks.filter( ( ask ) => ask.choice !== this.SKIP ).forEach( ( ask ) => {
      const family = desk.index.family( ask.choice );
      if ( family ) ask.entries.forEach( ( entry ) => this.place( placed , entry , family , desk.index ) );
    } );
    return [
      ...placed.added.map( ( { id , family , visit } ) => ( { collection: "visits" , id: id , change: ( now ) => ( now === null ? { client_id: family , ...visit } : undefined ) } ) ),
      ...plan.tallies.map( ( { day , count } ) => ( { collection: "day_tallies" , id: day , change: ( now ) => {
        const tally = ClosetRules.tally( now );
        return tally.shopped_for > 0 ? undefined : { ...tally , shopped_for: count };
      } } ) ),
    ];
  },

  // ---- a full closet copy ---------------------------------------------------

  // held: what ClosetCopy.open answered. missing: records the closet lacks, by
  // collection; asks: those that differ, where the closet's stays unless the
  // choice is ADD. owner: whether this is the owner, whose settings are left
  // out for anyone else.
  async copy( held , desk , owner = true ) {
    const plan = { kind: "copy" , made_at: held.made_at , missing: {} , same: 0 , asks: [] , left: [] , merged: 0 };
    const records = held.records || {};
    const names = new Map( ( records.clients || [] ).map( ( { id , data } ) => {
      try { return [ id , ClosetRules.name( ClosetRules.family( data ) ) ]; } catch ( error ) { return [ id , "" ]; }
    } ) );
    const shape = {
      clients: ( data ) => ClosetRules.family( data ),
      visits: ( data ) => ClosetRules.visit( data ),
      day_tallies: ( data , id ) => { if ( !ClosetDays.valid( id ) ) throw this.fail( "closet_invalid" ); ClosetRules.tally( data ); },
      settings: ( data , id ) => {
        const field = ClosetSettings.ofId( id );
        if ( field ) ClosetSettings.read( field.path , data.value );
        else if ( id === ClosetDesk.GOOGLE_SHEET ) { if ( data.value !== null && !ClosetGoogleSheet.parse( ( data.value && data.value.url ) + "#" + ( data.value && data.value.secret ) ) ) throw this.fail( "closet_invalid" ); }
        else if ( id !== ClosetDesk.WEBSITE_KEY || !data.value || !data.value.private || !data.value.public ) throw this.fail( "closet_invalid" );
      },
    };
    const title = ( collection , id , data ) => {
      if ( collection === "clients" ) return names.get( id ) || id;
      if ( collection === "visits" ) return ClosetRules.visit( data ).name + ", " + ClosetDays.label( data.day );
      return collection === "day_tallies" ? ClosetDays.label( id ) : id;
    };
    for ( const collection of ClosetKeys.COLLECTIONS ) {
      const now = new Map( ( await desk.store.list( collection ) ).records.map( ( record ) => [ record.id , record ] ) );
      plan.missing[ collection ] = [];
      for ( const record of records[ collection ] || [] ) {
        const { id , data } = record;
        const here = now.get( id );
        if ( here && DocsSync.same( here.data , data ) ) { plan.same += 1; continue; }
        try {
          if ( !DocsCrypto.validDocId( id ) || !data ) throw this.fail( "closet_invalid" );
          shape[ collection ]( data , id );
        } catch ( error ) {
          if ( !error.code ) throw error;
          plan.left.push( { where: null , name: collection === "settings" ? String( id ) : names.get( id ) || String( id ) , reason: "closet_invalid" } );
          continue;
        }
        if ( !owner && collection === "settings" && ClosetDesk.OWNER_SETTINGS.includes( id ) ) {
          plan.left.push( { where: null , name: String( id ) , reason: "owner_only" } );
          continue;
        }
        const entry = { collection: collection , id: id , data: data , name: title( collection , id , data ) };
        // It is part of another family by now, and its visits with it.
        if ( !here && collection === "clients" && desk.index.ownerOf( id ) ) plan.merged += 1;
        else if ( !here ) plan.missing[ collection ].push( entry );
        else plan.asks.push( { ...entry , key: String( plan.asks.length ) , choice: this.SKIP , differences: collection === "clients" ? this.differences( ClosetRules.family( here.data ) , ClosetRules.family( data ) , desk.index.zone ) : [] } );
      }
    }
    return plan;
  },

  copySteps( plan ) {
    return [
      // Families before their visits.
      ...ClosetKeys.COLLECTIONS.flatMap( ( collection ) => plan.missing[ collection ] ).map( ( { collection , id , data } ) => ( { collection: collection , id: id , change: ( now ) => ( now === null ? data : undefined ) } ) ),
      ...plan.asks.filter( ( ask ) => ask.choice === this.ADD ).map( ( { collection , id , data } ) => ( { collection: collection , id: id , change: ( now ) => ( now === null ? undefined : data ) } ) ),
    ];
  },

  // ---- saving ---------------------------------------------------------------

  steps( plan , desk ) {
    if ( plan.kind === "families" ) return this.familySteps( plan , desk );
    return plan.kind === "check_ins" ? this.checkInSteps( plan , desk ) : this.copySteps( plan );
  },

  // Saves the steps one by one, and answers what was saved: { done , error }.
  // done is [ { collection , id , before , after } ], and error what stopped
  // it, or null. progress( done , total ) as it goes.
  async run( desk , steps , progress = () => {} ) {
    const done = [];
    let error = null;
    for ( const [ at , { collection , id , change } ] of steps.entries() ) {
      try {
        const saved = await desk.store.swap( collection , id , change );
        if ( saved ) done.push( { collection: collection , id: id , ...saved } );
      } catch ( problem ) {
        error = problem;
        break;
      }
      progress( at + 1 , steps.length );
    }
    if ( !error ) await desk.refresh();
    return { done: done , error: error };
  },

  // Takes back what run saved, the last first. What someone changed since then
  // stays: answers how many records were left for that.
  async undo( desk , done , progress = () => {} ) {
    const ours = new Set( done.map( ( each ) => each.id ) );
    await desk.refresh();
    let kept = 0;
    for ( const [ at , { collection , id , before , after } ] of done.slice().reverse().entries() ) {
      const busy = collection === "clients" && before === null && desk.index.visitsOf( id ).some( ( visit ) => !ours.has( visit.id ) );
      let stays = false;
      await desk.store.swap( collection , id , ( now ) => {
        stays = false;
        if ( now === null ) return undefined;
        if ( !busy && DocsSync.same( now , after ) ) return before;
        stays = true;
        if ( before === null || collection !== "clients" ) return undefined;
        // Where both changed a field, the later change stays.
        stays = false;
        return DocsSync.mergeFields( { base: after , mine: now , theirs: before , clashes: [] } );
      } );
      if ( stays ) kept += 1;
      progress( at + 1 , done.length );
    }
    await desk.refresh();
    return kept;
  },
};
