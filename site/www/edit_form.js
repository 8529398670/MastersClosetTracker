// The form for a family that the closet already has, on their own phone. It is
// the desk's (family_form.js) in the order a family reads it, and shows what
// this phone knows, filled in. What the closet does not have is a button to add
// it, and what the closet has but this phone does not know says so, with a
// button to change it.
class EditForm extends FamilyForm {
  static NAMES = [ "identity.first_name" , "identity.middle_name" , "identity.last_name" ];
  static ADDRESS = [ "street_number" , "street_name" , "city" , "state" , "zipcode" ].map( ( name ) => "identity.address." + name );

  // known: { sheet , on_file , hints } (phone.js). draft: a sheet of what they typed
  // before and the desk has not seen, or null. most: people in a family.
  constructor( holder , { known , draft , most } ) {
    super( holder , { phone: true , names: "ticket_name" in known.sheet , family: PhoneCode.record( known.sheet ) , values: { max_family_size: most } } );
    this.known = known;
    // Parts of the form that are open: their paths -> whether the phone knows
    // what the closet has there.
    this.opened = new Map();
    this.size = Dom.el( "span" , { class: "site-size" } );
    this.people.querySelector( "legend" ).append( this.size );
    this.showFull();
    EditForm.NAMES.forEach( ( path ) => { this.inputs.get( path ).required = path !== EditForm.NAMES[ 1 ] && Boolean( known.sheet[ path ] ); } );
    // What nobody changed yet.
    this.before = this.told( PhoneCode.paths().filter( ( path ) => path in known.sheet ) );
    if ( draft ) this.fill( PhoneCode.record( draft , this.family ) );

    const address = Dom.el( "div" , { class: "site-grid" , children: EditForm.ADDRESS.map( ( path ) => this.cells.get( path ) ) } );
    const field = ( path , word ) => this.part( [ path ] , "field_" + path.replaceAll( "." , "_" ) , word , this.cells.get( path ) , draft );
    const section = ( ...parts ) => Dom.el( "div" , { class: "site-section" , children: parts } );
    holder.replaceChildren(
      section( field( EditForm.NAMES[ 0 ] , "first_name" ) , field( EditForm.NAMES[ 1 ] , "middle_name" ) , field( EditForm.NAMES[ 2 ] , "last_name" ) ),
      section( this.part( [ PhoneCode.SIZE , PhoneCode.PEOPLE ] , "field_family_members" , "family_members" , this.people , draft ) ),
      section( field( "phone_number" , "phone" ) , field( "email_address" , "email" ) , this.part( EditForm.ADDRESS , "address" , "" , address , draft ) ),
      section( this.part( [ "language" ] , "field_language" , "language" , this.cells.get( "language" ) , draft ) , ...( this.names ? [ this.cells.get( "ticket_name" ) ] : [] ) ) );
    ClosetLanguages.label( holder , this.language.value );
  }

  // The hint of what the closet has there, or "". An address as it is written:
  // "1••• M•••, D•••, OH 454••".
  hint( paths ) {
    const { hints } = this.known;
    if ( !hints ) return "";
    if ( paths !== EditForm.ADDRESS ) return hints[ paths[ 0 ] ] || "";
    const [ number , street , city , state , zipcode ] = paths.map( ( path ) => hints[ path ] );
    const words = ( ...parts ) => parts.filter( Boolean ).join( " " );
    return [ words( number , street ) , city , words( state , zipcode ) ].filter( Boolean ).join( ", " );
  }

  // One part of the form: open, or a button that opens it.
  part( paths , key , word , inside , draft ) {
    const { sheet , on_file } = this.known;
    const knows = paths.every( ( path ) => path in sheet );
    const filled = paths.some( ( path ) => ( Array.isArray( sheet[ path ] ) ? true : sheet[ path ] ) );
    const open = () => this.opened.set( paths , knows );
    const typed = draft && paths.some( ( path ) => path in draft );
    if ( typed || filled || ( knows && paths[ 0 ] === "language" ) ) {
      open();
      return inside;
    }
    const holder = Dom.el( "div" );
    const show = () => {
      open();
      // Nothing is picked until they do.
      if ( paths[ 0 ] === "language" ) {
        this.language.prepend( Dom.el( "option" , { attrs: { value: "" } } ) );
        this.language.value = "";
      }
      holder.replaceWith( inside );
      ClosetLanguages.label( inside , this.language.value );
      ( inside.querySelector( "input, select" ) || inside.querySelector( "button" ) ).focus();
    };
    const name = ClosetPieces.text( key );
    if ( knows ) {
      const add = ClosetPieces.button( ClosetPieces.text( "add_field" , { field: name.toLowerCase() } ) , show , { icon: "bi-plus-lg" , class: "btn-sm" } );
      if ( word ) add.append( Dom.el( "span" , { class: "fw-normal" , attrs: { "data-label-word": word } } ) );
      holder.append( add );
      return holder;
    }
    const kept = paths.some( ( path ) => on_file.includes( path ) );
    const hint = kept ? this.hint( paths ) : "";
    holder.className = "site-kept";
    holder.append(
      Dom.el( "div" , { children: [
        word ? this.label( "div" , key , word ) : Dom.el( "div" , { class: "form-label" , text: name } ),
        Dom.el( "div" , { class: "small text-body-secondary" , children: [
          ...( kept ? [ Dom.el( "i" , { class: "bi bi-lock" , attrs: { "aria-hidden": "true" } } ) ] : [] ),
          Dom.el( "span" , { text: ClosetPieces.text( kept ? "on_file" : "not_on_phone" ) } ),
        ] } ),
        ...( hint ? [ Dom.el( "div" , { class: "site-hint" , children: [ Dom.el( "bdi" , { text: hint , attrs: { dir: "ltr" } } ) ] } ) ] : [] ),
      ] } ),
      ClosetPieces.button( ClosetPieces.text( "change_this" ) , show , { class: "btn-sm" , label: ClosetPieces.text( "change_this" ) + ": " + name } ) );
    return holder;
  }

  // The size is beside the heading here, counted from the people under it.
  showFull() {
    super.showFull();
    if ( this.size ) Dom.text( this.size , ClosetPieces.text( "field_family_size" ) + ": " + this.inputs.get( "family_size" ).value );
  }

  told( paths ) {
    const sheet = this.sheet();
    return Object.fromEntries( paths.filter( ( path ) => path in sheet ).map( ( path ) => [ path , sheet[ path ] ] ) );
  }

  // What is different from what the closet has. A part that was opened without
  // knowing what the closet has, and left empty, is not.
  changes() {
    const now = Array.from( this.opened ).flatMap( ( [ paths , knows ] ) => {
      const { [ PhoneCode.SIZE ]: size , ...rest } = this.told( paths );
      return knows || Object.keys( PhoneCode.filled( rest ) ).length ? paths : [];
    } );
    return PhoneCode.changes( this.before , this.told( [ ...now , ...( this.names ? [ "ticket_name" ] : [] ) ] ) );
  }
}
