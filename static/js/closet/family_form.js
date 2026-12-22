// The form for one family, the same for a new one (New User, and on the
// check-in screen), for editing one (Users), and on the family's own phone
// (site/www/join.js).
//
// It is no <form>: a scanner ends each barcode with Enter, which would send a
// half-filled one.
class FamilyForm {
  // desk: how many of the 12 columns each takes on a wide desk screen.
  static fields = [
    { path: "identity.first_name" , word: "first_name" , desk: 2 , required: true , fill: "given-name" },
    { path: "identity.middle_name" , word: "middle_name" , desk: 2 , fill: "additional-name" },
    { path: "identity.last_name" , word: "last_name" , desk: 2 , required: true , fill: "family-name" },
    { path: "email_address" , word: "email" , desk: 4 , type: "email" , fill: "email" },
    { path: "phone_number" , word: "phone" , desk: 2 , type: "tel" , fill: "tel" },
    { path: "family_size" , word: "family_size" , desk: 2 , type: "number" },
    { path: "identity.address.street_number" , word: "street_number" , desk: 2 },
    { path: "identity.address.street_name" , word: "street_name" , desk: 3 },
    { path: "identity.address.city" , word: "city" , desk: 3 , fill: "address-level2" },
    { path: "identity.address.state" , word: "state" , desk: 2 , fill: "address-level1" },
    { path: "identity.address.zipcode" , word: "zip" , desk: 2 , fill: "postal-code" },
  ];

  static ADULT = 18;
  // The choices of the ticket.name setting (rules.js).
  static TICKET_NAMES = [ "full" , "last" , "none" ];
  static count = 0;

  // Paints the form into holder. family: the one to edit, as desk.family
  // gives it, or null. badge: where the verified button goes. values: the
  // closet's settings.
  //
  // phone: on the family's own phone, which has neither barcodes nor the
  // verified mark. names: whether the name on their tickets can be chosen.
  constructor( holder , { family , badge , values , phone = false , names = !phone } ) {
    this.holder = holder;
    this.badge = badge;
    this.family = family || null;
    this.values = values;
    this.phone = phone;
    this.names = names;
    this.most = values.max_family_size;
    this.id = "family-form-" + ( FamilyForm.count += 1 );
    this.inputs = new Map();
    // Path -> what holds that field, with its label.
    this.cells = new Map();
    this.members = Dom.el( "div" , { class: phone ? "" : "row row-cols-1 row-cols-xl-2 gx-4" } );
    this.codes = Dom.el( "div" );
    this.full = Dom.el( "p" , { class: "form-text mb-0" , attrs: { role: "status" } } );
    this.addMember = ClosetPieces.button( ClosetPieces.text( "add_member" ) , () => {
      this.memberRow( { age: -1 } );
      this.countMembers();
      this.toNew( this.members , this.addMember );
    } , { icon: "bi-plus-lg" , class: "btn-sm" , write: true , grows: true } );
    this.addCode = ClosetPieces.button( ClosetPieces.text( "add_barcode" ) , () => {
      this.codeRow( "" );
      this.toNew( this.codes , this.addCode );
    } , { icon: "bi-plus-lg" , class: "btn-sm" , write: true , grows: true } );
    const option = ( text , value ) => Dom.el( "option" , { text: text , attrs: { value: value } } );
    this.language = Dom.el( "select" , { class: "form-select" , attrs: { id: this.id + "-language" } , children: ClosetLanguages.list.map( ( each ) => option( each.name , each.code ) ) } );
    this.language.addEventListener( "change" , () => ClosetLanguages.label( holder , this.language.value ) );
    // The choice for the name on their tickets, or "" for the closet's.
    const choice = ( name ) => ClosetPieces.text( "choice_ticket_name_" + name );
    const closets = values[ "ticket.name" ];
    this.ticketName = Dom.el( "select" , { class: "form-select" , attrs: { id: this.id + "-ticket-name" } , children: [
      option( closets ? ClosetPieces.text( "ticket_name_default" , { choice: choice( closets ) } ) : ClosetPieces.text( "ticket_name_closets" ) , "" ),
      ...FamilyForm.TICKET_NAMES.map( ( each ) => option( choice( each ) , each ) ),
    ] } );

    const cell = ( path , desk , children ) => {
      this.cells.set( path , Dom.el( "div" , { class: "col-sm-6 col-lg-4" + ( phone ? "" : " align-self-xl-end col-xl-" + desk ) , children: children } ) );
      return this.cells.get( path );
    };
    const group = ( key , word , desk , ...children ) => Dom.el( "fieldset" , { class: phone ? "col-lg-6" : "col-xl-" + desk , children: [ this.label( "legend" , key , word ) , ...children ] } );
    this.people = group( "field_family_members" , "family_members" , 9 , this.members , this.addMember , this.full );
    // On the desk the size starts the last row, after the address.
    const fields = phone ? FamilyForm.fields : [ ...FamilyForm.fields.filter( ( field ) => field.path !== "family_size" ) , FamilyForm.fields.find( ( field ) => field.path === "family_size" ) ];
    holder.replaceChildren( Dom.el( "div" , { class: "row g-3 mb-3" , children: [
      ...fields.map( ( field ) => cell( field.path , field.desk , this.input( field ) ) ),
      cell( "language" , 3 , [ this.label( "label" , "field_language" , "language" , this.language.id ) , this.language ] ),
      ...( names ? [ cell( "ticket_name" , 5 , [ Dom.el( "label" , { class: "form-label" , text: ClosetPieces.text( "setting_ticket_name" ) , attrs: { for: this.ticketName.id } } ) , this.ticketName ] ) ] : [] ),
      this.people,
      ...( phone ? [] : [ group( "field_barcodes" , "barcodes" , 3 , this.codes , this.addCode ) ] ),
    ] } ) );

    this.inputs.get( "identity.address.zipcode" ).addEventListener( "input" , () => this.checkZip() );
    this.fill( this.family || {} );
    // Only what someone changes by hand from here on counts as typed.
    this.start = this.text();
  }

  label( tag , key , word , id ) {
    return Dom.el( tag , { class: "form-label" , attrs: id ? { for: id } : {} , children: [
      Dom.el( "span" , { text: ClosetPieces.text( key ) + " " } ),
      Dom.el( "span" , { class: "fw-normal text-body-secondary" , attrs: { "data-label-word": word } } ),
    ] } );
  }

  // On the desk, autocomplete is a word no browser knows: with "off" Chrome
  // still offers to save a typed address.
  input( { path , word , type , required , fill } ) {
    const id = this.id + "-" + word;
    const input = Dom.el( "input" , { class: "form-control" , attrs: { id: id , type: type || "text" , autocomplete: this.phone ? fill || "off" : "closet-family" } } );
    if ( required && !this.family ) input.required = true;
    const parts = [ this.label( "label" , "field_" + path.replaceAll( "." , "_" ) , word , id ) , input ];
    if ( path === "family_size" ) {
      input.min = 1;
      if ( this.most ) input.max = this.most;
      if ( this.family ) {
        // Worked out from the members listed below.
        input.readOnly = true;
        input.tabIndex = -1;
        input.title = ClosetPieces.text( "size_hint" );
      }
    } else {
      input.maxLength = 200;
    }
    this.inputs.set( path , input );
    return parts;
  }

  // ---- family members and barcodes ------------------------------------------

  // Into the row that button just added. The page stays where it is, unless
  // the row or the button under it is out of sight: then only as far as needed.
  toNew( rows , button ) {
    rows.lastElementChild.querySelector( "input" ).focus( { preventScroll: true } );
    Dom.reveal( button );
  }

  rows() { return Array.from( this.members.children ); }

  memberRow( member ) {
    const word = ( key ) => ClosetPieces.text( key );
    const number = this.rows().length + 1;
    const age = Dom.el( "input" , { class: "form-control closet-age" , attrs: { type: "number" , min: "0" , max: "130" , "aria-label": ClosetPieces.text( "member_age" , { number: number } ) } } );
    if ( member.age >= 0 ) age.value = member.age;
    if ( this.phone ) age.placeholder = word( "age" );
    const sexes = [ "" , "male" , "female" ].map( ( sex ) => Dom.el( "option" , { attrs: { value: sex } } ) );
    const sex = Dom.el( "select" , { class: "form-select closet-sex" , attrs: { "aria-label": ClosetPieces.text( "member_sex" , { number: number } ) } , children: sexes } );
    sex.value = member.sex || "";
    const spouse = Dom.el( "input" , { class: "form-check-input" , attrs: { type: "checkbox" } } );
    spouse.checked = Boolean( member.spouse );

    // Boy or girl under 18, man or woman from then on, as the check-in screen
    // counts them. Only an adult can be the spouse.
    const told = () => {
      const years = this.age( age );
      const [ male , female ] = years < 0 ? [ "male" , "female" ] : years < FamilyForm.ADULT ? [ "boy" , "girl" ] : [ "man" , "woman" ];
      [ "sex" , male , female ].forEach( ( key , at ) => Dom.text( sexes[ at ] , word( key ) ) );
      spouse.disabled = years < FamilyForm.ADULT;
      if ( spouse.disabled ) spouse.checked = false;
    };
    age.addEventListener( "input" , told );
    told();

    const row = Dom.el( "div" , { class: "closet-member" , children: [
      Dom.el( "label" , { class: "closet-inline" , children: [ Dom.el( "span" , { class: "small text-body-secondary" , text: word( "age" ) } ) , age ] } ),
      sex,
      Dom.el( "label" , { class: "closet-inline small" , children: [ spouse , Dom.el( "span" , { text: word( "spouse" ) } ) ] } ),
      ClosetPieces.button( "" , () => { row.remove(); this.countMembers(); } , { icon: "bi-trash" , label: word( "remove_member" ) , class: "btn-sm" , write: true } ),
    ] } );
    row.read = () => ( { ...member , age: this.age( age ) , sex: sex.value , spouse: spouse.checked } );
    this.members.append( row );
  }

  age( input ) {
    return /^\d+$/.test( input.value ) ? Math.min( Number( input.value ) , 130 ) : -1;
  }

  // Every row is a person, also one with nothing filled in. Called when rows
  // come or go, not on opening: a family may be larger than the people listed.
  countMembers() {
    this.inputs.get( "family_size" ).value = this.rows().length + 1;
    this.showFull();
  }

  showFull() {
    const full = this.most > 0 && this.rows().length >= this.most - 1;
    this.addMember.disabled = full;
    Dom.text( this.full , full ? ClosetPieces.text( "size_full" , { count: this.most } ) : "" );
  }

  codeRow( code ) {
    const word = ClosetPieces.text( "barcode" );
    const input = Dom.el( "input" , { class: "form-control" , attrs: { type: "text" , autocomplete: "off" , spellcheck: "false" , maxlength: "64" , placeholder: word , "aria-label": word } } );
    input.value = code;
    const row = Dom.el( "div" , { class: "closet-code-row" , children: [ input , ClosetPieces.button( "" , async () => {
      const typed = input.value.trim();
      if ( !typed || await Dom.confirm( ClosetPieces.text( "remove_barcode_confirm" , { barcode: typed } ) ) ) row.remove();
    } , { icon: "bi-trash" , label: ClosetPieces.text( "remove_barcode" ) , class: "btn-sm" , write: true } ) ] } );
    this.codes.append( row );
  }

  // ---- filling and reading --------------------------------------------------

  static at( record , path ) {
    return path.split( "." ).reduce( ( value , name ) => ( value ? value[ name ] : undefined ) , record );
  }

  // Shows a whole family, or what a phone's code holds.
  fill( record ) {
    this.inputs.forEach( ( input , path ) => { input.value = FamilyForm.at( record , path ) || ""; } );
    this.language.value = ClosetLanguages.of( record.language ).code;
    ClosetLanguages.label( this.holder , this.language.value );
    this.ticketName.value = record.ticket_name || "";
    this.members.replaceChildren();
    ( record.family_members || [] ).slice( 0 , this.family || !this.most ? undefined : this.most - 1 ).forEach( ( member ) => this.memberRow( member ) );
    this.codes.replaceChildren();
    ( record.barcodes || [] ).forEach( ( code ) => this.codeRow( code ) );
    if ( !record.family_size ) this.countMembers();
    this.showFull();
    if ( this.phone ) return;
    this.setVerified( Boolean( record.verified ) );
    if ( !this.family ) this.checkZip();
  }

  setVerified( verified ) {
    this.verified = verified;
    ClosetScreens.verified( this.badge , verified , ( next ) => this.setVerified( next ) );
  }

  // Saving does this too. Here it shows.
  checkZip() {
    if ( this.phone ) return;
    const local = this.values.auto_verify_zipcode;
    if ( local && !this.verified && this.inputs.get( "identity.address.zipcode" ).value.trim() === local ) this.setVerified( true );
  }

  // The family as the form has it. What the form does not show stays as it was.
  read() {
    const record = structuredClone( this.family || {} );
    this.inputs.forEach( ( input , path ) => {
      const names = path.split( "." ) , last = names.pop();
      const holder = names.reduce( ( value , name ) => ( value[ name ] = value[ name ] || {} ) , record );
      holder[ last ] = path === "family_size" ? Math.max( Math.trunc( Number( input.value ) ) || 1 , 1 ) : input.value.trim();
    } );
    record.family_members = this.rows().map( ( row ) => row.read() );
    if ( !this.phone ) record.barcodes = Array.from( this.codes.querySelectorAll( "input" ) , ( input ) => ClosetScreens.desk.barcodeIn( input.value ) ).filter( Boolean );
    // A language from elsewhere that this list lacks shows as English; only
    // picking another one changes it.
    const before = record.language || "";
    record.language = ClosetLanguages.of( before ).code === this.language.value && before ? before : this.language.value;
    if ( this.names ) record.ticket_name = this.ticketName.value;
    if ( !this.phone ) record.verified = this.verified;
    return record;
  }

  // The same as a sheet (phone_code.js), with only what the form asks.
  sheet() {
    const sheet = PhoneCode.sheet( this.read() );
    if ( !this.names ) delete sheet.ticket_name;
    return sheet;
  }

  text() { return JSON.stringify( this.read() ); }
  changed() { return this.text() !== this.start; }

  // Marks a name that is missing, and answers whether none is.
  valid() {
    const missing = Array.from( this.inputs.values() ).filter( ( input ) => input.required && input.value.trim() === "" );
    missing.forEach( ( input ) => Dom.fieldError( input , ClosetPieces.text( "name_needed" ) ) );
    if ( missing.length ) missing[ 0 ].focus();
    return missing.length === 0;
  }

  focus() { this.inputs.get( "identity.first_name" ).focus(); }
}
