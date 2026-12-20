// The form for one family, the same for a new one (New User, and on the
// check-in screen) and for editing one (Users).
//
// It is no <form>: a scanner ends each barcode with Enter, which would send a
// half-filled one.
class FamilyForm {
  static fields = [
    { path: "identity.first_name" , word: "first_name" , required: true },
    { path: "identity.middle_name" , word: "middle_name" },
    { path: "identity.last_name" , word: "last_name" , required: true },
    { path: "email_address" , word: "email" , type: "email" },
    { path: "phone_number" , word: "phone" , type: "tel" },
    { path: "family_size" , word: "family_size" , type: "number" },
    { path: "identity.address.street_number" , word: "street_number" },
    { path: "identity.address.street_name" , word: "street_name" },
    { path: "identity.address.city" , word: "city" },
    { path: "identity.address.state" , word: "state" },
    { path: "identity.address.zipcode" , word: "zip" },
  ];

  static count = 0;

  // Paints the form into holder. family: the one to edit, as desk.family
  // gives it, or null. badge: where the verified button goes. values: the
  // closet's settings.
  constructor( holder , { family , badge , values } ) {
    this.holder = holder;
    this.badge = badge;
    this.family = family || null;
    this.values = values;
    this.most = values.max_family_size;
    this.id = "family-form-" + ( FamilyForm.count += 1 );
    this.inputs = new Map();
    this.members = Dom.el( "div" );
    this.codes = Dom.el( "div" );
    this.full = Dom.el( "p" , { class: "form-text mb-0" , attrs: { role: "status" } } );
    this.addMember = ClosetScreens.button( ClosetScreens.text( "add_member" ) , () => {
      this.memberRow( { age: -1 } );
      this.countMembers();
      this.members.lastElementChild.querySelector( "input" ).focus();
    } , { icon: "bi-plus-lg" , class: "btn-sm" , write: true } );
    this.language = Dom.el( "select" , { class: "form-select" , attrs: { id: this.id + "-language" } , children: ClosetLanguages.list.map( ( each ) => Dom.el( "option" , { text: each.name , attrs: { value: each.code } } ) ) } );
    this.language.addEventListener( "change" , () => ClosetLanguages.label( holder , this.language.value ) );
    // Their own choice for the name on their tickets, or "" for the closet's.
    const choice = ( name ) => ClosetScreens.text( "choice_ticket_name_" + name );
    this.ticketName = Dom.el( "select" , { class: "form-select" , attrs: { id: this.id + "-ticket-name" } , children: [
      Dom.el( "option" , { text: ClosetScreens.text( "ticket_name_default" , { choice: choice( values[ "ticket.name" ] ) } ) , attrs: { value: "" } } ),
      ...ClosetSettings.field( "ticket.name" ).choices.map( ( each ) => Dom.el( "option" , { text: choice( each ) , attrs: { value: each } } ) ),
    ] } );

    const cell = ( children ) => Dom.el( "div" , { class: "col-sm-6 col-lg-4" , children: children } );
    const group = ( key , word , ...children ) => Dom.el( "fieldset" , { class: "col-lg-6" , children: [ this.label( "legend" , key , word ) , ...children ] } );
    holder.replaceChildren( Dom.el( "div" , { class: "row g-3 mb-3" , children: [
      ...FamilyForm.fields.map( ( field ) => cell( this.input( field ) ) ),
      cell( [ this.label( "label" , "field_language" , "language" , this.language.id ) , this.language ] ),
      cell( [ Dom.el( "label" , { class: "form-label" , text: ClosetScreens.text( "setting_ticket_name" ) , attrs: { for: this.ticketName.id } } ) , this.ticketName ] ),
      group( "field_family_members" , "family_members" , this.members , this.addMember , this.full ),
      group( "field_barcodes" , "barcodes" , this.codes , ClosetScreens.button( ClosetScreens.text( "add_barcode" ) , () => {
        this.codeRow( "" );
        this.codes.lastElementChild.querySelector( "input" ).focus();
      } , { icon: "bi-plus-lg" , class: "btn-sm" , write: true } ) ),
    ] } ) );

    this.inputs.get( "identity.address.zipcode" ).addEventListener( "input" , () => this.checkZip() );
    this.fill( this.family || {} );
    // Only what someone changes by hand from here on counts as typed.
    this.start = this.text();
  }

  label( tag , key , word , id ) {
    return Dom.el( tag , { class: "form-label" , attrs: id ? { for: id } : {} , children: [
      Dom.el( "span" , { text: ClosetScreens.text( key ) + " " } ),
      Dom.el( "span" , { class: "fw-normal text-body-secondary" , attrs: { "data-label-word": word } } ),
    ] } );
  }

  input( { path , word , type , required } ) {
    const id = this.id + "-" + word;
    const input = Dom.el( "input" , { class: "form-control" , attrs: { id: id , type: type || "text" , autocomplete: "off" } } );
    if ( required && !this.family ) input.required = true;
    const parts = [ this.label( "label" , "field_" + path.replaceAll( "." , "_" ) , word , id ) , input ];
    if ( path === "family_size" ) {
      input.min = 1;
      if ( this.most ) input.max = this.most;
      if ( this.family ) {
        // Worked out from the members listed below.
        input.readOnly = true;
        input.tabIndex = -1;
        input.title = ClosetScreens.text( "size_hint" );
      }
    } else {
      input.maxLength = 200;
    }
    this.inputs.set( path , input );
    return parts;
  }

  // ---- family members and barcodes ------------------------------------------

  rows() { return Array.from( this.members.children ); }

  memberRow( member ) {
    const word = ( key ) => ClosetScreens.text( key );
    const number = this.rows().length + 1;
    const age = Dom.el( "input" , { class: "form-control closet-age" , attrs: { type: "number" , min: "0" , max: "130" , "aria-label": ClosetScreens.text( "member_age" , { number: number } ) } } );
    if ( member.age >= 0 ) age.value = member.age;
    const sexes = [ "" , "male" , "female" ].map( ( sex ) => Dom.el( "option" , { attrs: { value: sex } } ) );
    const sex = Dom.el( "select" , { class: "form-select closet-sex" , attrs: { "aria-label": ClosetScreens.text( "member_sex" , { number: number } ) } , children: sexes } );
    sex.value = member.sex || "";
    const spouse = Dom.el( "input" , { class: "form-check-input" , attrs: { type: "checkbox" } } );
    spouse.checked = Boolean( member.spouse );

    // Boy or girl under 18, man or woman from then on, as the check-in screen
    // counts them. Only an adult can be the spouse.
    const told = () => {
      const years = this.age( age );
      const [ male , female ] = years < 0 ? [ "male" , "female" ] : years < ClosetCheckIn.ADULT ? [ "boy" , "girl" ] : [ "man" , "woman" ];
      [ "sex" , male , female ].forEach( ( key , at ) => Dom.text( sexes[ at ] , word( key ) ) );
      spouse.disabled = years < ClosetCheckIn.ADULT;
      if ( spouse.disabled ) spouse.checked = false;
    };
    age.addEventListener( "input" , told );
    told();

    const row = Dom.el( "div" , { class: "closet-member" , children: [
      Dom.el( "label" , { class: "closet-inline" , children: [ Dom.el( "span" , { class: "small text-body-secondary" , text: word( "age" ) } ) , age ] } ),
      sex,
      Dom.el( "label" , { class: "closet-inline small" , children: [ spouse , Dom.el( "span" , { text: word( "spouse" ) } ) ] } ),
      ClosetScreens.button( "" , () => { row.remove(); this.countMembers(); } , { icon: "bi-trash" , label: word( "remove_member" ) , class: "btn-sm" , write: true } ),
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
    Dom.text( this.full , full ? ClosetScreens.text( "size_full" , { count: this.most } ) : "" );
  }

  codeRow( code ) {
    const word = ClosetScreens.text( "barcode" );
    const input = Dom.el( "input" , { class: "form-control" , attrs: { type: "text" , autocomplete: "off" , spellcheck: "false" , maxlength: "64" , placeholder: word , "aria-label": word } } );
    input.value = code;
    const row = Dom.el( "div" , { class: "closet-code-row" , children: [ input , ClosetScreens.button( "" , async () => {
      const typed = input.value.trim();
      if ( !typed || await Dom.confirm( ClosetScreens.text( "remove_barcode_confirm" , { barcode: typed } ) ) ) row.remove();
    } , { icon: "bi-trash" , label: ClosetScreens.text( "remove_barcode" ) , class: "btn-sm" , write: true } ) ] } );
    this.codes.append( row );
  }

  // ---- filling and reading --------------------------------------------------

  static at( record , path ) {
    return path.split( "." ).reduce( ( value , name ) => ( value ? value[ name ] : undefined ) , record );
  }

  // Shows a whole family, or what a pre-signup code holds.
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
    this.setVerified( Boolean( record.verified ) );
    if ( !this.family ) this.checkZip();
  }

  setVerified( verified ) {
    this.verified = verified;
    ClosetScreens.verified( this.badge , verified , ( next ) => this.setVerified( next ) );
  }

  // Saving does this too. Here it shows.
  checkZip() {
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
    record.barcodes = Array.from( this.codes.querySelectorAll( "input" ) , ( input ) => ClosetScreens.desk.barcodeIn( input.value ) ).filter( Boolean );
    // A language from elsewhere that this list lacks shows as English; only
    // picking another one changes it.
    const before = record.language || "";
    record.language = ClosetLanguages.of( before ).code === this.language.value && before ? before : this.language.value;
    record.ticket_name = this.ticketName.value;
    record.verified = this.verified;
    return record;
  }

  text() { return JSON.stringify( this.read() ); }
  changed() { return this.text() !== this.start; }

  // Marks a name that is missing, and answers whether none is.
  valid() {
    const missing = Array.from( this.inputs.values() ).filter( ( input ) => input.required && input.value.trim() === "" );
    missing.forEach( ( input ) => Dom.fieldError( input , ClosetScreens.text( "name_needed" ) ) );
    if ( missing.length ) missing[ 0 ].focus();
    return missing.length === 0;
  }

  focus() { this.inputs.get( "identity.first_name" ).focus(); }
}
