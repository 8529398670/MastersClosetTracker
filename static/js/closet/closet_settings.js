// The closet's own settings (ClosetSettings in rules.js). An admin changes
// what everyone shares; a laptop's own can be changed by whoever uses it.
const ClosetSettingsScreen = ClosetScreens.add( {
  view: "closet-settings",
  inputs: new Map(),

  init() {
    Dom.onPress( Dom.get( "closet-printer-test" ) , () => this.test() );
    Dom.onSubmit( Dom.get( "closet-settings-form" ) , ( event ) => this.save( event ) );
    Dom.onSubmit( Dom.get( "website-key-form" ) , ( event ) => this.saveKey( event ) );
  },

  open() {
    if ( !this.editing() ) this.paint();
    this.paintKey();
    this.findPrinters();
  },
  refresh() {
    if ( !this.editing() ) this.paint();
    this.paintKey();
  },

  clear() {
    this.inputs.clear();
    Dom.clear( Dom.get( "closet-settings-fields" ) );
  },

  // ---- the website key (phone_code.js) --------------------------------------

  // Whether the closet's key is the pair of the public half in config.yaml,
  // which only the server knows. Offline, it says what it can.
  async paintKey() {
    const { desk } = ClosetScreens , key = desk.websiteKey;
    Dom.show( Dom.get( "website-key-card" ) , ClosetScreens.admin );
    if ( !ClosetScreens.admin ) return;
    const status = await Api.closetStatus().catch( () => null );
    if ( ClosetScreens.desk !== desk ) return;
    const config = status ? status.website_key || "" : null;
    const state = config === null ? ( key ? "website_key_unchecked" : "website_key_needed" )
      : config === "" ? ( key ? "website_key_orphan" : "website_key_none" )
      : !key ? "website_key_needed"
      : key.public === config ? "website_key_ok" : "website_key_differs";
    this.configKey = config;
    Dom.text( Dom.get( "website-key-state" ) , ClosetScreens.text( state ) );
    Dom.show( Dom.get( "website-key-form" ) , config !== null && config !== "" && ( !key || key.public !== config ) );
  },

  async saveKey( event ) {
    event.preventDefault();
    const { desk } = ClosetScreens , field = Dom.get( "website-key-private" );
    if ( !this.configKey ) return;
    if ( desk.websiteKey && !await Dom.confirm( ClosetScreens.text( "website_key_confirm" ) ) ) return;
    if ( ClosetScreens.desk !== desk || !await ClosetScreens.save( "" , () => desk.setWebsiteKey( field.value , this.configKey ) ) || ClosetScreens.desk !== desk ) return;
    field.value = "";
    await this.paintKey();
    Dom.toast( ClosetScreens.text( "website_key_saved" ) , "ok" );
  },

  // ---- the printer ----------------------------------------------------------

  // Says whether the print helper is there, and offers the printers it knows.
  // Asking also makes the browser ask its own question, whether the page may
  // reach this computer, here rather than with a family waiting.
  async findPrinters() {
    const state = Dom.get( "closet-printer-state" );
    Dom.text( state , ClosetScreens.text( "printer_looking" ) );
    let names = null , text;
    try {
      names = await ClosetPrinter.printers();
      text = names === null ? ClosetScreens.text( "printer_no_helper" ) : ClosetScreens.count( "printer_found" , names.length );
    } catch ( error ) {
      text = ClosetPrinter.reason( error );
    }
    Dom.text( state , text );
    Dom.get( "closet-printer-names" ).replaceChildren( ...( names || [] ).map( ( name ) => Dom.el( "option" , { attrs: { value: name } } ) ) );
  },

  // Prints a ticket of nobody, with what the form says now, saved or not.
  async test() {
    const { values } = ClosetScreens;
    const now = { ...values };
    try {
      Object.entries( this.edits() ).forEach( ( [ path , raw ] ) => { now[ path ] = ClosetSettings.read( path , raw ); } );
    } catch ( error ) {
      this.wrong( error );
      return;
    }
    try {
      if ( await ClosetPrinter.print( [ ClosetPrinter.sample( now ) ] , now ) === "printer" ) Dom.toast( ClosetScreens.count( "printed" , 1 ) , "ok" );
    } catch ( error ) {
      App.showError( ClosetPrinter.reason( error ) );
    }
    this.findPrinters();
  },

  // Says what is wrong with a setting, beside it.
  wrong( error ) {
    const at = this.inputs.get( error.path );
    const text = Dom.worded( error ).replace( "{low}" , error.low ).replace( "{high}" , error.high );
    if ( !at ) return App.showError( text );
    Dom.fieldError( at.input , text );
    at.input.focus();
  },

  read( path ) {
    const { input } = this.inputs.get( path );
    return input.value;
  },

  edits() {
    return Object.fromEntries( Array.from( this.inputs ).filter( ( [ path , { input , start } ] ) => !input.disabled && this.read( path ) !== start ).map( ( [ path ] ) => [ path , this.read( path ) ] ) );
  },

  editing() { return Object.keys( this.edits() ).length > 0; },

  paint() {
    const { values , admin } = ClosetScreens;
    this.inputs.clear();
    const sections = new Map();
    ClosetSettings.fields.forEach( ( field ) => {
      if ( !sections.has( field.section ) ) sections.set( field.section , [] );
      sections.get( field.section ).push( this.field( field , values[ field.path ] , admin ) );
    } );
    Dom.swap( Dom.get( "closet-settings-fields" ) , ...Array.from( sections , ( [ section , cells ] ) => Dom.el( "fieldset" , { class: "mb-4" , children: [
      Dom.el( "legend" , { class: "h5" , text: ClosetScreens.text( "section_" + section ) } ),
      Dom.el( "div" , { class: "row g-3" , children: cells } ),
    ] } ) ) );
  },

  field( { path , kind , laptop , low , high , choices } , value , admin ) {
    const name = path.replaceAll( "." , "_" );
    const id = "closet-setting-" + name.replaceAll( "_" , "-" );
    const help = ClosetScreens.text( "help_" + name );
    const input = kind === "choice"
      ? Dom.el( "select" , { class: "form-select" , attrs: { id: id } , children: choices.map( ( each ) => Dom.el( "option" , { text: ClosetScreens.text( "choice_" + name + "_" + each ) , attrs: { value: each } } ) ) } )
      : Dom.el( "input" , { class: "form-control" , attrs: { id: id , type: kind === "text" ? "text" : "number" , autocomplete: "off" } } );
    input.value = value;
    if ( kind === "int" || kind === "float" ) Object.assign( input , { min: low , max: high , step: kind === "int" ? 1 : "any" } );
    input.disabled = App.currentUser.role === "viewer" || ( !admin && !laptop );
    if ( path === "printer.printer_name" ) input.setAttribute( "list" , "closet-printer-names" );
    if ( help ) input.setAttribute( "aria-describedby" , id + "-help" );
    this.inputs.set( path , { input: input , start: input.value } );
    const label = Dom.el( "label" , { class: "form-label" , text: ClosetScreens.text( "setting_" + name ) , attrs: { for: id } } );
    return Dom.el( "div" , { class: "col-md-6" , children: [
      label,
      input,
      ...( help ? [ Dom.el( "div" , { class: "form-text" , text: help , attrs: { id: id + "-help" } } ) ] : [] ),
    ] } );
  },

  async save( event ) {
    event.preventDefault();
    const { desk } = ClosetScreens;
    const edits = this.edits();
    const before = Object.fromEntries( Object.keys( edits ).map( ( path ) => [ path , ClosetScreens.values[ path ] ] ) );
    if ( !Object.keys( edits ).length ) {
      Dom.toast( I18n.get( "ui.unchanged" ) , "ok" );
      return;
    }
    const set = async ( values ) => {
      await desk.saveSettings( values );
      if ( ClosetScreens.desk === desk ) this.paint();
    };
    try {
      await Undo.run( { label: ClosetScreens.text( "undo_settings" ) , toast: true , do: () => set( edits ) , undo: () => set( before ) } );
    } catch ( error ) {
      this.wrong( error );
      return;
    }
    Undo.saved( Dom.get( "closet-settings-form" ) );
  },
} );
