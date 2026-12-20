// The form for one family, the same for a new one (New User, and on the
// check-in screen), for editing one (Users), and on the family's own phone
// (site/www/join.js).
//
// It is no <form>: a scanner ends each barcode with Enter, which would send a
// half-filled one.
class FamilyForm {
  static fields = [
    { path: "identity.first_name" , word: "first_name" , required: true , fill: "given-name" },
    { path: "identity.middle_name" , word: "middle_name" , fill: "additional-name" },
    { path: "identity.last_name" , word: "last_name" , required: true , fill: "family-name" },
    { path: "email_address" , word: "email" , type: "email" , fill: "email" },
    { path: "phone_number" , word: "phone" , type: "tel" , fill: "tel" },
    { path: "family_size" , word: "family_size" , type: "number" },
    { path: "identity.address.street_number" , word: "street_number" },
    { path: "identity.address.street_name" , word: "street_name" },
    { path: "identity.address.city" , word: "city" , fill: "address-level2" },
    { path: "identity.address.state" , word: "state" , fill: "address-level1" },
    { path: "identity.address.zipcode" , word: "zip" , fill: "postal-code" },
  ];

  static ADULT = 18;
  // The choices of the ticket.name setting (rules.js).
  static TICKET_NAMES = [ "full" , "last" , "none" ];
  // Picked in a list where leaving it alone means no change.
  static UNCHANGED = "-";
  static count = 0;

  // Paints the form into holder. family: the one to edit, as desk.family
  // gives it, or null. badge: where the verified button goes. values: the
  // closet's settings.
  //
  // phone: on the family's own phone, which has neither barcodes nor the
  // verified mark. blank: there, when it does not know all that the closet has,
  // so a field it was not told stays as it is when left empty.
  constructor( holder , { family , badge , values , phone = false , blank = false } ) {
    this.holder = holder;
    this.badge = badge;
    this.family = family || null;
    this.values = values;
    this.phone = phone;
    this.blank = blank;
    this.most = values.max_family_size;
    this.id = "family-form-" + ( FamilyForm.count += 1 );
    this.inputs = new Map();
    this.members = Dom.el( "div" );
    this.codes = Dom.el( "div" );
    this.full = Dom.el( "p" , { class: "form-text mb-0" , attrs: { role: "status" } } );
    this.addMember = ClosetPieces.button( ClosetPieces.text( "add_member" ) , () => {
      this.memberRow( { age: -1 } );
      this.countMembers();
      this.members.lastElementChild.querySelector( "input" ).focus();
    } , { icon: "bi-plus-lg" , class: "btn-sm" , write: true } );
    const option = ( text , value ) => Dom.el( "option" , { text: text , attrs: { value: value } } );
    const unchanged = blank ? [ option( ClosetPieces.text( "unchanged" ) , FamilyForm.UNCHANGED ) ] : [];
    this.language = Dom.el( "select" , { class: "form-select" , attrs: { id: this.id + "-language" } , children: [ ...unchanged.map( ( each ) => each.cloneNode( true ) ) , ...ClosetLanguages.list.map( ( each ) => option( each.name , each.code ) ) ] } );
    this.language.addEventListener( "change" , () => ClosetLanguages.label( holder , this.language.value ) );
    // Their own choice for the name on their tickets, or "" for the closet's.
    const choice = ( name ) => ClosetPieces.text( "choice_ticket_name_" + name );
    const closets = values[ "ticket.name" ];
    this.ticketName = Dom.el( "select" , { class: "form-select" , attrs: { id: this.id + "-ticket-name" } , children: [
      ...unchanged,
      option( closets ? ClosetPieces.text( "ticket_name_default" , { choice: choice( closets ) } ) : ClosetPieces.text( "ticket_name_closets" ) , "" ),
      ...FamilyForm.TICKET_NAMES.map( ( each ) => option( choice( each ) , each ) ),
    ] } );

    const cell = ( children ) => Dom.el( "div" , { class: "col-sm-6 col-lg-4" , children: children } );
    const group = ( key , word , ...children ) => Dom.el( "fieldset" , { class: "col-lg-6" , children: [ this.label( "legend" , key , word ) , ...children ] } );
    holder.replaceChildren( Dom.el( "div" , { class: "row g-3 mb-3" , children: [
      ...FamilyForm.fields.map( ( field ) => cell( this.input( field ) ) ),
      cell( [ this.label( "label" , "field_language" , "language" , this.language.id ) , this.language ] ),
      cell( [ Dom.el( "label" , { class: "form-label" , text: ClosetPieces.text( "setting_ticket_name" ) , attrs: { for: this.ticketName.id } } ) , this.ticketName ] ),
      group( "field_family_members" , "family_members" , this.members , this.addMember , this.full ),
      ...( phone ? [] : [ group( "field_barcodes" , "barcodes" , this.codes , ClosetPieces.button( ClosetPieces.text( "add_barcode" ) , () => {
        this.codeRow( "" );
        this.codes.lastElementChild.querySelector( "input" ).focus();
      } , { icon: "bi-plus-lg" , class: "btn-sm" , write: true } ) ) ] ),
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
    if ( required && !this.family && !this.blank ) input.required = true;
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
      if ( this.blank && FamilyForm.at( this.family , path ) === undefined ) input.placeholder = ClosetPieces.text( "unchanged" );
    }
    this.inputs.set( path , input );
    return parts;
  }

  // ---- family members and barcodes ------------------------------------------

  rows() { return Array.from( this.members.children ); }

  memberRow( member ) {
    const word = ( key ) => ClosetPieces.text( key );
    const number = this.rows().length + 1;
    const age = Dom.el( "input" , { class: "form-control closet-age" , attrs: { type: "number" , min: "0" , max: "130" , "aria-label": ClosetPieces.text( "member_age" , { number: number } ) } } );
    if ( member.age >= 0 ) age.value = member.age;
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
    const people = this.rows().length;
    this.inputs.get( "family_size" ).value = this.blank && !this.family && !people ? "" : people + 1;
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
    const kept = ( value ) => ( this.blank && value === undefined ? FamilyForm.UNCHANGED : value );
    this.language.value = kept( record.language ) === FamilyForm.UNCHANGED ? FamilyForm.UNCHANGED : ClosetLanguages.of( record.language ).code;
    ClosetLanguages.label( this.holder , this.language.value );
    this.ticketName.value = kept( record.ticket_name ) || "";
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
      // 0: not said, which only a blank form on a phone can leave.
      holder[ last ] = path === "family_size" ? this.blank && !input.value ? 0 : Math.max( Math.trunc( Number( input.value ) ) || 1 , 1 ) : input.value.trim();
    } );
    record.family_members = this.rows().map( ( row ) => row.read() );
    if ( !this.phone ) record.barcodes = Array.from( this.codes.querySelectorAll( "input" ) , ( input ) => ClosetScreens.desk.barcodeIn( input.value ) ).filter( Boolean );
    // A language from elsewhere that this list lacks shows as English; only
    // picking another one changes it.
    const before = record.language || "";
    record.language = ClosetLanguages.of( before ).code === this.language.value && before ? before : this.language.value;
    record.ticket_name = this.ticketName.value;
    if ( !this.phone ) record.verified = this.verified;
    return record;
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
