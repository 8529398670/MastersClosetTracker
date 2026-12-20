// Registering a family away from the desk. The check-in screen has the same
// form (family_form.js).
const ClosetNewUser = ClosetScreens.add( {
  view: "new-user",
  form: null,
  made: null,

  init() {
    Dom.onPress( Dom.get( "new-user-create" ) , () => this.create() );
    Dom.get( "new-user-check-in" ).addEventListener( "click" , () => ClosetScreens.go( "check-in" , { family: this.made.uuid } ) );
    Dom.get( "new-user-edit" ).addEventListener( "click" , () => ClosetScreens.go( "clients" , { family: this.made.uuid } ) );
    Dom.get( "new-user-another" ).addEventListener( "click" , () => this.blank() );
  },

  open() {
    if ( this.form && this.form.changed() ) return;
    this.blank();
  },

  blank() {
    this.clear();
    this.form = new FamilyForm( Dom.get( "new-user-form" ) , { badge: Dom.get( "new-user-verified" ) , values: ClosetScreens.values } );
    Dom.show( Dom.get( "new-user-panel" ) , true );
    this.form.focus();
  },

  refresh() {},

  clear() {
    this.form = null;
    this.made = null;
    Dom.show( Dom.get( "new-user-panel" ) , false );
    Dom.show( Dom.get( "new-user-done" ) , false );
    [ "new-user-form" , "new-user-verified" , "new-user-name" , "new-user-pass" , "new-user-link" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
  },

  editing() { return this.form !== null && this.form.changed(); },

  async create() {
    const { desk } = ClosetScreens;
    if ( !this.form.valid() ) return;
    const entered = this.form.read();
    const id = DocsCrypto.newId();
    if ( !await ClosetScreens.save( "undo_add" , () => desk.register( entered , id ) , ClosetScreens.admin ? () => desk.remove( id ) : null ) ) return;
    if ( ClosetScreens.desk !== desk ) return;
    this.clear();
    this.made = desk.family( id );
    const site = ClosetScreens.values[ "ticket.public_url" ] , [ barcode ] = this.made.barcodes;
    Dom.text( Dom.get( "new-user-name" ) , ClosetScreens.text( "created_heading" , { name: this.made.name_string } ) );
    // Without a website there is no pass to offer.
    Dom.show( Dom.get( "new-user-pass-part" ) , site !== "" );
    if ( site ) {
      const info = await desk.phoneInfo( id , barcode );
      // Another screen, or locked, by now.
      if ( ClosetScreens.desk !== desk || !this.made || this.made.uuid !== id ) return;
      const link = ClosetPass.url( site , barcode );
      const draw = ( more ) => ClosetPass.draw( Dom.get( "new-user-pass" ) , { site: site , barcode: barcode , size: 300 , info: more } );
      draw( info );
      // Then only the barcode, which says nothing about them.
      window.setTimeout( () => { if ( this.made && this.made.uuid === id ) draw( "" ); } , ClosetPass.SHOWN_MS );
      Dom.swap( Dom.get( "new-user-link" ) , Dom.el( "a" , { text: link , attrs: { href: link , target: "_blank" , rel: "noopener noreferrer" } } ) );
    }
    Dom.show( Dom.get( "new-user-done" ) , true );
    Dom.get( "new-user-check-in" ).focus();
  },
} );
