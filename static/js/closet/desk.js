// What the closet does, as operations the screens call: look families up,
// register and edit them, check them in, the history, the settings and the
// spreadsheets. Every rule of a save is applied here, whichever screen it
// came from.
//
// Looking things up answers at once, from memory. A save answers once it is
// in the offline copy, sent or not, and what is in memory knows it by then.
// All of it works offline but merging families.

class ClosetDesk {
  // store: an open ClosetStore. who: the name on the account, for check-ins on
  // a laptop without one. kept: where this laptop's own settings live, instead
  // of localStorage.
  constructor( { store , who = "" , kept } ) {
    this.store = store;
    this.who = who;
    this.kept = kept || window.localStorage;
    this.index = new ClosetIndex( {} );
    this.broken = 0;
    // The website key's { public , private }, or null before an admin
    // entered it (setWebsiteKey).
    this.websiteKey = null;
    // The Google Sheet's { url , secret } (google_sheet.js), or null.
    this.googleSheet = null;
    // How the last sending to it went: { at , count } or { at , error }.
    this.sheetSent = null;
    this.sending = null;
    this.reading = Promise.resolve();
    // Family id -> when it was last checked in here.
    this.checkedIn = new Map();
  }

  // The closet's time now, by the server's clock.
  now() { return new Date( ClosetClock.now() ).toISOString(); }
  today() { return ClosetDays.key( this.now() , this.index.zone ); }

  // Reads the offline copy again. One at a time, so an older reading never
  // replaces a newer one.
  refresh() {
    const read = this.reading.then( async () => {
      const [ families , visits , tallies , settings ] = await Promise.all( [ "clients" , "visits" , "day_tallies" , "settings" ].map( ( name ) => this.store.list( name ) ) );
      this.index = new ClosetIndex( { families: families.records , visits: visits.records , tallies: tallies.records , values: this.valuesOf( settings.records ) } );
      const key = settings.records.find( ( record ) => record.id === ClosetDesk.WEBSITE_KEY );
      this.websiteKey = key && key.data ? key.data.value : null;
      const sheet = settings.records.find( ( record ) => record.id === ClosetDesk.GOOGLE_SHEET );
      this.googleSheet = sheet && sheet.data && sheet.data.value ? sheet.data.value : null;
      this.broken = this.index.broken + [ families , visits , tallies , settings ].reduce( ( sum , each ) => sum + each.broken , 0 );
    } );
    this.reading = read.catch( () => {} );
    return read;
  }

  found( id ) {
    const family = this.index.family( id );
    if ( !family ) throw ClosetRules.fail( "closet_gone" );
    return family;
  }

  // ---- looking up -----------------------------------------------------------

  family( id ) {
    return this.index.familyView( this.found( id ).id , this.now() );
  }

  // The family a scanned card is for, or null. duplicate_barcode says how many
  // have that card when it is more than one.
  byBarcode( code ) {
    const holders = this.index.byBarcode( ClosetText.trim( code ) );
    if ( !holders.length ) return null;
    return { ...this.family( holders[ 0 ].id ) , ...( holders.length > 1 ? { duplicate_barcode: holders.length } : {} ) };
  }

  search( query , limit = 25 ) {
    return this.index.search( query , limit ).map( ( family ) => this.index.summary( family ) );
  }

  // The families who were here last.
  recent( limit = 25 ) {
    return this.index.recent( limit ).map( ( row ) => this.index.summary( row.family ) );
  }

  // Every family whose last visit was today.
  hereToday() {
    const today = this.today();
    return this.index.recent().filter( ( row ) => row.last.data.day === today ).map( ( row ) => this.index.summary( row.family ) );
  }

  similar( id ) {
    this.found( id );
    return this.index.similar( id ).map( ( family ) => this.index.summary( family ) );
  }

  // Groups of families that look like one: [ { members } ].
  duplicates() {
    return this.index.duplicates().map( ( group ) => ( { members: group.map( ( { family , reasons } ) => ( {
      ...this.index.summary( family ),
      email_address: family.data.email_address,
      phone_number: family.data.phone_number,
      address: family.data.identity.address,
      created_date: ClosetDays.dateText( family.data.created_at , this.index.zone ),
      reasons: reasons,
    } ) ) } ) );
  }

  barcodes() { return this.index.barcodeRows(); }

  // What the check-in screen shows before anything is saved.
  checkInScreen( id ) {
    const family = this.found( id );
    const { values } = this.index;
    return {
      result: this.index.standing( family.id , this.now() ).outcome,
      user: this.family( family.id ),
      balance_config: ClosetSettings.allowance( values ),
      ticket: this.ticket( family ),
    };
  }

  // A ticket for the whole family, before anyone changes it.
  ticket( family ) {
    const { values } = this.index;
    return {
      shopping_for: family.data.family_size,
      clothing_per_person: values[ "balance.general.total" ],
      pants_limit: values[ "balance.general.bottoms" ],
      shoes_limit: values[ "balance.shoes" ],
      accessories_limit: values[ "balance.accessories" ],
      seasonal_limit: values[ "balance.seasonals" ],
      family_name: this.ticketName( family ),
      language: family.data.language,
    };
  }

  // What was typed or scanned where a barcode goes: of a pass link or a ticket,
  // its barcode.
  barcodeIn( text ) {
    return this.index.ticketCode( ClosetPass.typed( text ) ).barcode;
  }

  // How a family's name is on their tickets, "full", "last" or "none": as
  // chosen for them, or else as the closet does.
  nameChoice( { data } ) {
    const { choices } = ClosetSettings.field( "ticket.name" );
    const choice = choices.includes( data.ticket_name ) ? data.ticket_name : this.index.values[ "ticket.name" ];
    return choice === "last" && !data.identity.last_name ? "full" : choice;
  }

  ticketName( family ) {
    const choice = this.nameChoice( family );
    return choice === "none" ? "" : choice === "last" ? family.data.identity.last_name : family.name;
  }

  // Whether families choose that on their own phones.
  namesByFamily() { return this.index.values[ "ticket.name_by_family" ] === "on"; }

  // One row for each collection day, newest first.
  days() {
    return this.index.days().map( ( row ) => this.index.dayRow( row ) );
  }

  // A day as the screens write it, or 2026-06-27.
  dayOf( text ) {
    const day = ClosetDays.parse( text );
    if ( !day ) throw ClosetRules.fail( "closet_bad_day" );
    return day;
  }

  // One day's check-ins, oldest first, with who was here for the first time.
  day( text ) {
    const day = this.dayOf( text );
    const visits = this.index.day( day );
    const firsts = this.index.firstVisits( visits.map( ( visit ) => visit.data.client_id ) );
    const check_ins = visits.map( ( visit ) => ( { ...this.index.checkInView( visit ) , ...( firsts[ visit.data.client_id ] === visit.id ? { first_visit: true } : {} ) } ) );
    return { date: ClosetDays.label( day ) , check_ins: check_ins , manual: this.manual( day ) };
  }

  manual( day ) {
    const { shopped_for , note } = this.index.tally( day );
    return { date: ClosetDays.label( day ) , shopped_for: shopped_for , note: note };
  }

  // ---- families -------------------------------------------------------------

  about() {
    const { values } = this.index;
    return { now: this.now() , max_family_size: values.max_family_size , zipcode: values.auto_verify_zipcode , taken: ( code ) => this.index.barcodeTaken( code ) };
  }

  // Registers a family. With no name at all it gets a made-up one, so that a
  // check-in can start before the name is known.
  async register( input , id = DocsCrypto.newId() ) {
    const record = ClosetRules.family( input );
    const { identity } = record;
    if ( ClosetText.trim( identity.first_name + identity.middle_name + identity.last_name ) === "" ) {
      const digits = () => String( crypto.getRandomValues( new Uint32Array( 1 ) )[ 0 ] % 1000000 ).padStart( 6 , "0" );
      record.identity = { ...identity , first_name: "Temp" , middle_name: digits() , last_name: digits() };
    }
    const about = this.about();
    await this.store.create( "clients" , ClosetRules.prepare( { ...record , created_at: about.now } , null , about ) , id );
    await this.refresh();
    return this.family( id );
  }

  // Saves an edit. loaded is the family as the form got it and edited as the
  // form left it: only what differs between them is saved, so a form that was
  // open for a while does not undo what someone else changed meanwhile.
  async update( id , loaded , edited ) {
    const { id: at } = this.found( id );
    const before = ClosetRules.family( loaded ) , after = ClosetRules.family( edited );
    await this.store.edit( "clients" , at , ( now ) => {
      const current = ClosetRules.family( now );
      const merged = DocsSync.mergeFields( { base: before , mine: after , theirs: current , clashes: [] } );
      // A screen is not shown when the family registered.
      return ClosetRules.prepare( { ...merged , created_at: current.created_at } , current , this.about() );
    } );
    await this.refresh();
    return this.family( at );
  }

  // ---- what comes from and goes to a family's phone (phone_code.js) ----------

  // What a scanned code holds: { sheet , barcode , edit , sign_up }.
  async readCode( text ) {
    const found = await PhoneCode.open( text , this.websiteKey );
    const { sheet } = found;
    Object.entries( sheet ).forEach( ( [ path , value ] ) => { if ( typeof value === "string" ) sheet[ path ] = value.replace( /\p{Cc}+/gu , " " ); } );
    if ( !ClosetLanguages.list.some( ( each ) => each.code === sheet.language ) ) delete sheet.language;
    if ( !this.namesByFamily() || ![ "" , ...ClosetSettings.field( "ticket.name" ).choices ].includes( sheet.ticket_name ) ) delete sheet.ticket_name;
    return found;
  }

  // The family that signed up with this code before, or null.
  signedUp( { sign_up } ) {
    return ( sign_up && Array.from( this.index.families.values() ).find( ( { data } ) => data.sign_up === sign_up ) ) || null;
  }

  // What would change if a code were accepted: a sheet. Nothing, when somebody
  // answered for that code before.
  phoneChanges( id , { sheet , edit } ) {
    const { data } = this.found( id );
    return ( data.phone_edits || [] ).includes( edit ) ? {} : PhoneCode.changes( PhoneCode.sheet( data ) , sheet );
  }

  // Saves the changes of a code that were accepted, by their paths, and
  // remembers that the whole code was answered: the others are not asked about
  // again. Answers the family before and after, for update to take it back.
  async answerPhone( id , code , accepted ) {
    const before = this.family( id );
    const changes = Object.fromEntries( Object.entries( this.phoneChanges( id , code ) ).filter( ( [ path ] ) => accepted.includes( path ) ) );
    const after = PhoneCode.record( changes , before );
    if ( changes.family_members ) after.family_members = ClosetDesk.sameMembers( before.family_members , changes.family_members );
    after.phone_edits = [ ...( before.phone_edits || [] ) , ...( code.edit ? [ code.edit ] : [] ) ].slice( -10 );
    return { before: before , after: await this.update( id , before , after ) };
  }

  // A code has only ages, sexes and who is the spouse. Whatever else is on file
  // about a person stays with them.
  static sameMembers( old , now ) {
    const left = old.slice();
    const like = ( a , b ) => a.age === b.age && a.sex === b.sex && a.spouse === b.spouse;
    const exact = now.map( ( each ) => {
      const at = left.findIndex( ( other ) => other && like( other , each ) );
      return at < 0 ? null : left.splice( at , 1 , null )[ 0 ];
    } );
    return now.map( ( each , at ) => ( { ...( exact[ at ] || ( old.length === now.length && left[ at ] ) || {} ) , ...each } ) );
  }

  // Their details as their phone may have them.
  phoneSheet( { data } ) {
    const sheet = PhoneCode.sheet( data );
    if ( !this.namesByFamily() ) delete sheet.ticket_name;
    return sheet;
  }

  // A family's details for "Send to phone", or "" when there is no website key
  // yet. Whoever scans it can read them, so it is never printed. barcode: the
  // one in the link.
  async phoneInfo( id , barcode ) {
    const family = this.index.family( id );
    if ( !family || !this.websiteKey || !barcode ) return "";
    return PhoneCode.sealLink( this.phoneSheet( family ) , barcode , this.websiteKey.public , { edit: ClosetDesk.answered( family ) } );
  }

  // The change from a phone that was answered last, or "".
  static answered( { data } ) {
    return ( data.phone_edits || [] ).slice( -1 )[ 0 ] || "";
  }

  // Their details for a printed ticket: as much as the settings say, and nothing
  // of a family that is set to have no name on theirs. Only an unlocked closet can open them,
  // but with ticket.fill_form whoever scans the ticket reads the minimal part.
  // That never has more of their name than is printed.
  async ticketInfo( id , barcode ) {
    const family = this.index.family( id );
    return family ? this.familyInfo( family , barcode ) : "";
  }

  // The same for a family that need not be on file. values: the settings.
  async familyInfo( family , barcode , values = this.index.values ) {
    const much = values[ "ticket.phone_info" ];
    if ( much === "off" || values[ "ticket.public_url" ] === "" || !this.websiteKey || !barcode || family.data.ticket_name === "none" ) return "";
    const choice = this.nameChoice( family );
    const hidden = choice === "last" ? [ "identity.first_name" , "identity.middle_name" ] : [];
    const readable = values[ "ticket.fill_form" ] === "on" && choice !== "none" ? [ ...PhoneCode.MINIMAL.filter( ( path ) => !hidden.includes( path ) ) , PhoneCode.TICKET_NAME ] : [];
    // Nobody needs the minimal part twice.
    const sealed = much === "all" ? PhoneCode.paths() : readable.length ? [] : PhoneCode.MINIMAL;
    return PhoneCode.sealTicket( this.phoneSheet( family ) , barcode , this.websiteKey.public , { sealed: sealed , readable: readable , edit: ClosetDesk.answered( family ) } );
  }

  // Keeps the website key that `config website-key` made: private, the half
  // it printed, and public, the half in config.yaml. Refused unless the two
  // are one pair.
  async setWebsiteKey( private_half , public_half ) {
    const made = { public: public_half , private: ClosetText.trim( private_half ) };
    if ( !PhoneCode.validKey( made.public ) || !/^[A-Za-z0-9_-]{43}$/.test( made.private ) ) throw ClosetRules.fail( "closet_website_key_wrong" );
    try {
      const probe = await PhoneCode.wrap( { sheet: {} , barcode: "probe" } , made.public , "masters-closet key check" );
      await PhoneCode.unwrap( Uint8Array.from( probe ) , made , "masters-closet key check" );
    } catch ( error ) {
      throw ClosetRules.fail( "closet_website_key_wrong" );
    }
    await this.store.change( "settings" , ClosetDesk.WEBSITE_KEY , () => ( { value: made } ) );
    await this.refresh();
  }

  // ---- the Google Sheet (google_sheet.js) ----------------------------------

  // Keeps what the sheet's script printed, or forgets the sheet when text is
  // empty.
  async setGoogleSheet( text ) {
    const target = ClosetText.trim( text ) === "" ? null : ClosetGoogleSheet.parse( text );
    if ( ClosetText.trim( text ) !== "" && !target ) throw ClosetRules.fail( "closet_google_sheet_wrong" );
    await this.store.change( "settings" , ClosetDesk.GOOGLE_SHEET , () => ( { value: target } ) );
    this.sheetSent = null;
    await this.refresh();
  }

  // A tab for each collection day: that day's sheet of the Check-Ins export.
  dayTabs() {
    const used = new Set();
    return this.index.days().map( ( row ) => ( {
      day: row.day,
      name: ClosetExport.sheetName( ClosetDays.label( row.day ) , used ),
      rows: ClosetExport.dayRows( this.index , row.day ),
    } ) );
  }

  // Sends every day whose tab changed since this laptop last sent it, one at
  // a time, once at a time. Answers how many went, or throws why one did not.
  sendDays() {
    if ( !this.sending ) {
      this.sending = this.sendChanged().finally( () => { this.sending = null; } );
    }
    return this.sending;
  }

  async sendChanged() {
    const target = this.googleSheet;
    if ( !target ) return 0;
    const held = ClosetGoogleSheet.sent( this.kept , target.url );
    let count = 0;
    try {
      for ( const tab of this.dayTabs() ) {
        const mark = await ClosetGoogleSheet.mark( tab );
        if ( held.days[ tab.day ] === mark ) continue;
        await ClosetGoogleSheet.send( target , tab );
        held.days[ tab.day ] = mark;
        ClosetGoogleSheet.keep( this.kept , held );
        count++;
      }
    } catch ( error ) {
      this.sheetSent = { at: this.now() , error: error };
      throw error;
    }
    this.sheetSent = { at: this.now() , count: count };
    return count;
  }

  // ----------------------------------------------------------------------------

  // Their visits stay stored, and are shown nowhere. Answers the record, for
  // putBack.
  async remove( id ) {
    const family = this.found( id );
    await this.store.remove( "clients" , family.id );
    await this.refresh();
    return family.data;
  }

  async putBack( id , record ) {
    await this.store.create( "clients" , record , id );
    await this.refresh();
  }

  // Makes others part of keep, all at once or not at all. Their visits are not
  // rewritten: keep remembers the ids it took over (merged_from), and the
  // index follows them. A check-in of one of them that is still on its way
  // from an offline laptop arrives at keep too.
  async merge( keep , others ) {
    const ids = [ keep , ...others ].map( ( id ) => this.found( id ).id );
    if ( !others.length || new Set( ids ).size !== ids.length ) throw ClosetRules.fail( "closet_invalid" );
    await this.store.together( ids.map( ( id ) => ( { collection: "clients" , id: id } ) ) , ( records ) => {
      const [ kept , ...rest ] = records.map( ( each ) => ClosetRules.family( each ) );
      const merged_from = [ kept , ...rest ].flatMap( ( each ) => each.merged_from || [] ).concat( ids.slice( 1 ) );
      return [ { ...ClosetRules.merge( kept , rest , this.about() ) , merged_from: merged_from } , ...rest.map( () => null ) ];
    } );
    await this.refresh();
    return this.family( ids[ 0 ] );
  }

  // ---- visits ---------------------------------------------------------------

  // Checks a family in with the ticket the screen shows. It does not ask
  // whether they may come yet: the screen shows that, and serving them anyway
  // is up to the volunteer. request.again confirms a second check-in within
  // two minutes, which is otherwise refused (closet_recent_visit, with the
  // first one's visit_id).
  async checkIn( id , request , visit_id = DocsCrypto.newId() ) {
    const family = this.found( id );
    const { values } = this.index;
    const ticket = ClosetRules.cleanTicket( request , values[ "balance.general.total" ] );
    const now = this.now() , ms = Date.parse( now );
    const last = ClosetRules.lastVisit( this.index.visitsOf( family.id ) );
    // The one being saved right now is not in the index yet.
    const here = this.checkedIn.get( family.id );
    const recent = ( at ) => ms - at >= 0 && ms - at < ClosetRules.RECENT_MS;
    if ( !ticket.again ) {
      if ( here && recent( here.at ) ) throw ClosetRules.fail( "closet_recent_visit" , { visit_id: here.visit_id } );
      if ( last && recent( Date.parse( last.data.at ) ) ) throw ClosetRules.fail( "closet_recent_visit" , { visit_id: last.id } );
    }
    this.checkedIn.set( family.id , { at: ms , visit_id: visit_id } );
    try {
      await this.store.create( "visits" , ClosetRules.shoppingVisit( {
        client_id: family.id , name: family.name , at: now , zone: this.index.zone,
        ticket: { ...ticket , family_name: request.family_name === undefined ? this.ticketName( family ) : ticket.family_name , language: ticket.language || family.data.language , number: this.index.nextNumber( family.id ) },
        barcode: family.data.barcodes[ 0 ] || "",
        station: values[ "station.name" ] || this.who,
      } ) , visit_id );
    } catch ( error ) {
      this.checkedIn.delete( family.id );
      throw error;
    }
    await this.refresh();
    return this.index.checkInView( this.index.visit( visit_id ) );
  }

  async removeVisit( id ) {
    const visit = this.index.visit( id );
    if ( !visit ) throw ClosetRules.fail( "closet_gone" );
    await this.store.remove( "visits" , id );
    const here = this.checkedIn.get( visit.data.client_id );
    if ( here && here.visit_id === id ) this.checkedIn.delete( visit.data.client_id );
    await this.refresh();
    return visit.data;
  }

  async putBackVisit( id , record ) {
    await this.store.create( "visits" , record , id );
    await this.refresh();
  }

  // How many were served on handwritten tickets. Either may be left out, and
  // stays as it was.
  async setTally( text , { shopped_for , note } ) {
    const day = this.dayOf( text );
    const change = {};
    if ( shopped_for !== undefined ) change.shopped_for = Math.min( Math.max( ClosetRules.whole( shopped_for ) , 0 ) , 100000 );
    if ( note !== undefined ) change.note = ClosetText.trim( ClosetRules.text( note ) ).slice( 0 , 2000 );
    await this.store.change( "day_tallies" , day , ( now ) => ( { ...ClosetRules.tally( now ) , ...change } ) );
    await this.refresh();
    return this.manual( day );
  }

  // ---- settings -------------------------------------------------------------

  laptop() {
    try { return JSON.parse( this.kept.getItem( ClosetDesk.LAPTOP ) ) || {}; } catch ( error ) { return {}; }
  }

  // Every setting in effect: the closet's from its records, this laptop's own
  // from this browser.
  valuesOf( records ) {
    const saved = new Map();
    const laptop = this.laptop();
    ClosetSettings.fields.forEach( ( { path , laptop: own } ) => { if ( own && path in laptop ) saved.set( path , laptop[ path ] ); } );
    records.forEach( ( record ) => {
      const field = ClosetSettings.ofId( record.id );
      if ( field && record.data ) saved.set( field.path , record.data.value );
    } );
    return ClosetSettings.values( saved );
  }

  settings() {
    return { fields: ClosetSettings.fields , values: this.index.values };
  }

  // edits: path -> value, as a form has them. One bad value saves nothing, and
  // a value already in effect writes nothing.
  async saveSettings( edits ) {
    const changed = Object.entries( edits ).map( ( [ path , raw ] ) => [ path , ClosetSettings.read( path , raw ) ] ).filter( ( [ path , value ] ) => value !== this.index.values[ path ] );
    const own = changed.filter( ( [ path ] ) => ClosetSettings.field( path ).laptop );
    if ( own.length ) this.kept.setItem( ClosetDesk.LAPTOP , JSON.stringify( { ...this.laptop() , ...Object.fromEntries( own ) } ) );
    for ( const [ path , value ] of changed ) {
      if ( !ClosetSettings.field( path ).laptop ) await this.store.change( "settings" , ClosetSettings.idOf( path ) , () => ( { value: value } ) );
    }
    await this.refresh();
    return this.index.values;
  }

  // ---- files: { name , bytes } ----------------------------------------------

  exportFamilies() {
    return { name: "families_" + this.today().replaceAll( "-" , "" ) + ".xlsx" , bytes: ClosetExport.workbook( ClosetExport.families( this.index , this.now() ) ) };
  }

  // Everything in the closet, locked with its key (copy.js), with counts and
  // broken beside it.
  async exportCopy() {
    // What other laptops saved meanwhile, when there is a server to ask.
    await this.store.sync.sync();
    const made = await ClosetCopy.make( this.store , this.now() );
    return { name: "closet_copy_" + this.today().replaceAll( "-" , "" ) + ".json" , ...made };
  }

  exportHistory() {
    return { name: "checkins_" + this.today().replaceAll( "-" , "" ) + ".xlsx" , bytes: ClosetExport.workbook( ClosetExport.history( this.index , this.index.days() , this.now() ) ) };
  }

  exportDay( text ) {
    const day = this.dayOf( text );
    const total = this.index.days().find( ( row ) => row.day === day ) || { day: day , count: 0 , shopped_for: 0 , manual_shopped_for: 0 };
    return { name: "checkins_" + ClosetDays.label( day ) + ".xlsx" , bytes: ClosetExport.workbook( ClosetExport.history( this.index , [ total ] , this.now() ) ) };
  }

  exportBarcodes() {
    return { name: "barcodes_" + this.today().replaceAll( "-" , "" ) + ".xlsx" , bytes: ClosetExport.workbook( ClosetExport.barcodes( this.index , this.now() ) ) };
  }
}

// Where this laptop's own settings are kept.
ClosetDesk.LAPTOP = "closet-laptop";
// The id of the website key's record, among the settings.
ClosetDesk.WEBSITE_KEY = "website-key";
// The id of the Google Sheet's record, among the settings.
ClosetDesk.GOOGLE_SHEET = "google-sheet";
