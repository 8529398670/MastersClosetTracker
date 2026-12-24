// Import: pick a file, look at what it would change, then save it (import.js
// does the work). It is for admins, as its undo deletes what was added.
const ClosetImportPage = ClosetScreens.add( {
  view: "import",
  admins: true,
  // No more rows than this of one kind are drawn; the counts are of all.
  MOST: 200,
  KINDS: [ "families" , "check_ins" , "copy" ],
  // "", "key" (asking for the closet key of a copy), "plan", "saving" or "done".
  state: "",
  plan: null,
  file: null,
  // Counts the files picked, so that a slow one never replaces a later one.
  turn: 0,

  init() {
    this.KINDS.forEach( ( kind ) => {
      const input = Dom.get( "import-" + kind + "-file" );
      Dom.get( "import-" + kind ).addEventListener( "click" , () => input.click() );
      input.addEventListener( "change" , () => {
        const [ file ] = input.files;
        // So that the same file can be picked again.
        if ( file ) this.read( kind , file ).finally( () => { input.value = ""; } );
      } );
    } );
    Dom.onSubmit( Dom.get( "import-key-form" ) , ( event ) => this.onKey( event ) );
    Dom.get( "import-key-cancel" ).addEventListener( "click" , () => this.reset() );
    // A reload would stop it half way.
    window.addEventListener( "beforeunload" , ( event ) => { if ( this.state === "saving" ) event.preventDefault(); } );
  },

  open() { this.paint(); },
  // What is shown is a plan, which another laptop's changes do not touch.
  refresh() {},
  clear() { this.reset(); },
  editing() { return this.state !== "" && this.state !== "done"; },

  reset() {
    this.turn += 1;
    this.state = "";
    this.plan = null;
    this.file = null;
    Dom.get( "import-key" ).value = "";
    Dom.clear( Dom.get( "import-work" ) );
    this.paint();
  },

  // What was wrong with the last file or key says nothing about the next.
  calm() { Dom.show( Dom.get( "error-banner" ) , false ); },

  paint() {
    Dom.show( Dom.get( "import-start" ) , this.state === "" );
    Dom.show( Dom.get( "import-key-form" ) , this.state === "key" );
    Dom.show( Dom.get( "import-work" ) , [ "plan" , "saving" , "done" ].includes( this.state ) );
  },

  text( key , values ) { return ClosetScreens.text( "import_" + key , values ); },
  count( key , count ) { return ClosetScreens.count( "import_" + key , count ); },

  // ---- reading --------------------------------------------------------------

  async read( kind , file ) {
    const { desk } = ClosetScreens;
    this.reset();
    this.calm();
    const { turn } = this;
    const button = Dom.get( "import-" + kind );
    await Dom.busy( button , async () => {
      try {
        const bytes = new Uint8Array( await file.arrayBuffer() );
        if ( kind === "copy" ) {
          const copy = ClosetCopy.read( bytes );
          if ( this.turn !== turn ) return;
          this.file = { name: file.name , copy: copy };
          const { scope } = desk.store.client;
          if ( ClosetCopy.fits( copy , scope ) ) await this.openCopy( scope );
          else {
            // Made before the closet key was replaced.
            this.state = "key";
            Dom.text( Dom.get( "import-key-body" ) , this.text( "key_body" , { name: file.name } ) );
            this.paint();
            Dom.get( "import-key" ).focus();
          }
          return;
        }
        const sheets = await SheetReader.read( bytes , file.name );
        await desk.refresh();
        const plan = await ( kind === "families" ? ClosetImport.families( sheets , desk ) : ClosetImport.checkIns( sheets , desk ) );
        if ( this.turn !== turn || ClosetScreens.desk !== desk ) return;
        this.file = { name: file.name };
        this.show( plan );
      } catch ( error ) {
        if ( this.turn === turn ) App.showError( Dom.worded( error ) );
      }
    } );
  },

  async openCopy( scope ) {
    const { desk } = ClosetScreens , { turn } = this;
    const held = await ClosetCopy.open( this.file.copy , scope );
    await desk.refresh();
    const plan = await ClosetImport.copy( held , desk , Boolean( Closet.me.is_owner ) );
    if ( this.turn === turn && ClosetScreens.desk === desk ) this.show( plan );
  },

  async onKey( event ) {
    event.preventDefault();
    const input = Dom.get( "import-key" );
    const key = ClosetStore.keyIn( input.value );
    input.value = "";
    this.calm();
    const { turn } = this;
    try {
      if ( !key ) throw ClosetImport.fail( "closet_bad_key" );
      await this.openCopy( DocsCrypto.parseToken( key ) );
    } catch ( error ) {
      if ( this.turn !== turn ) return;
      App.showError( Dom.worded( error ) );
      input.focus();
    }
  },

  // ---- the preview ----------------------------------------------------------

  show( plan ) {
    this.plan = plan;
    this.state = "plan";
    const added = plan.kind === "copy" ? Object.values( plan.missing ).reduce( ( sum , list ) => sum + list.length , 0 ) : plan.added.length;
    this.save = ClosetScreens.button( "" , () => this.confirm() , { tone: "primary" } );
    const parts = plan.kind === "families" ? this.familyParts( plan ) : plan.kind === "check_ins" ? this.checkInParts( plan ) : this.copyParts( plan );
    Dom.swap( Dom.get( "import-work" ),
      Dom.el( "h3" , { class: "h5 text-break" , attrs: { tabindex: "-1" } , text: this.text( "heading_" + plan.kind , { name: this.file.name , date: plan.made_at ? new Date( plan.made_at ).toLocaleString() : "" } ) } ),
      Dom.el( "div" , { class: "closet-stats" , children: [
        ClosetScreens.stat( added , this.text( "new" ) ),
        plan.kind === "families" ? ClosetScreens.stat( plan.changed.length , this.text( "changed" ) ) : ClosetScreens.stat( plan.asks.length , this.text( plan.kind === "copy" ? "different" : "unclear" ) , plan.asks.length ? "warn" : "" ),
        ClosetScreens.stat( plan.same , this.text( "same" ) ),
      ] } ),
      ...parts,
      Dom.el( "div" , { class: "row-actions" , children: [ this.save , ClosetScreens.button( I18n.get( "ui.cancel" ) , () => this.reset() ) ] } ) );
    this.paint();
    this.told();
    Dom.get( "import-work" ).firstElementChild.focus();
  },

  // How many records the button will save, with the answers so far.
  told() {
    const count = ClosetImport.steps( this.plan , ClosetScreens.desk ).length;
    Dom.text( this.save , count ? this.count( "save" , count ) : this.text( "nothing" ) );
    this.save.disabled = !count;
  },

  // A part that folds: its heading, with how many, and a line for each.
  part( key , list , line , options = {} ) {
    if ( !list.length ) return null;
    const rows = list.slice( 0 , this.MOST ).map( line );
    if ( list.length > this.MOST ) rows.push( Dom.el( "p" , { class: "text-body-secondary mb-0" , text: this.text( "more" , { count: ( list.length - this.MOST ).toLocaleString() } ) } ) );
    const fold = Dom.el( "details" , { class: "card mb-3 closet-fold" , children: [
      Dom.el( "summary" , { class: "card-body" , children: [ Dom.el( "span" , { text: this.text( key ) + " " } ) , Dom.el( "span" , { class: "badge text-bg-" + ( options.tone || "secondary" ) , text: list.length.toLocaleString() } ) ] } ),
      Dom.el( "div" , { class: "card-body pt-0 closet-import-rows" , children: [ ...( options.body ? [ Dom.el( "p" , { class: "text-body-secondary" , text: options.body } ) ] : [] ) , ...( options.tools || [] ) , ...rows ] } ),
    ] } );
    fold.open = Boolean( options.open );
    return fold;
  },

  line( title , aside , ...more ) {
    return Dom.el( "div" , { class: "closet-import-row" , children: [
      Dom.el( "div" , { class: "closet-pick" , children: [ Dom.el( "span" , { class: "fw-semibold text-break" , text: title } ) , ...( aside instanceof Node ? [ aside ] : [ Dom.el( "span" , { class: "text-body-secondary small" , text: aside } ) ] ) ] } ),
      ...more,
    ] } );
  },

  // "First Name: Ann → Anna"
  differences( list ) {
    return Dom.el( "ul" , { class: "small mb-0 closet-import-changes" , children: list.map( ( { header , from , to } ) => Dom.el( "li" , { text: this.text( from === "" ? "change_set" : "change" , { field: header , from: from , to: to === "" ? this.text( "empty" ) : to } ) } ) ) } );
  },

  place( where ) {
    return where ? this.text( "row" , { sheet: where.sheet , number: where.number } ) : "";
  },

  left( plan ) {
    return this.part( "left" , plan.left , ( { where , name , reason , more } ) => {
      const { column = "" , text = "" , family = "" } = more || {};
      const why = Dom.worded( { message: reason } ).replaceAll( "{column}" , () => column ).replaceAll( "{text}" , () => text ).replaceAll( "{family}" , () => family );
      return this.line( name || this.text( "no_name" ) , this.place( where ) , Dom.el( "div" , { class: "small" , text: why } ) );
    } , { tone: "warning" , open: true , body: this.text( "left_body" ) } );
  },

  unknown( plan ) {
    return plan.unknown.length ? Dom.el( "p" , { class: "alert alert-warning" , text: this.text( "unknown" , { columns: plan.unknown.join( ", " ) } ) } ) : null;
  },

  // A list of answers to one question. options: [ value , text ].
  choose( label , options , value , change ) {
    const select = Dom.el( "select" , { class: "form-select form-select-sm" , attrs: { "aria-label": label } , children: options.map( ( [ each , text ] ) => Dom.el( "option" , { text: text , attrs: { value: each } } ) ) } );
    select.value = value;
    select.addEventListener( "change" , () => { change( select.value ); this.told(); } );
    return select;
  },

  // One answer for every question that can have it.
  all( options , plan , selects ) {
    return Dom.el( "div" , { class: "closet-tools" , children: options.map( ( [ value , key ] ) => ClosetScreens.button( this.text( key ) , () => {
      plan.asks.forEach( ( ask ) => { ask.choice = value; } );
      selects.forEach( ( select ) => {
        select.value = value;
        select.dispatchEvent( new Event( "change" ) );
      } );
      this.told();
    } , { class: "btn-sm" } ) ) } );
  },

  // Who a family in the closet is, beside its name.
  facts( { data } ) {
    const { address } = data.identity;
    return [ data.phone_number , [ address.street_number , address.street_name , address.city ].filter( Boolean ).join( " " ) , data.barcodes.join( ", " ) ].filter( Boolean ).join( " · " );
  },

  familyParts( plan ) {
    const selects = [];
    const ask = ( each ) => {
      const changes = Dom.el( "div" );
      const reasons = ( option ) => option.reasons.map( ( reason ) => ClosetScreens.text( "reason_" + reason ) ).join( ", " );
      const select = this.choose( this.text( "answer" , { name: each.name } ) , [
        [ ClosetImport.SKIP , this.text( "skip" ) ] , [ ClosetImport.ADD , this.text( "add" ) ],
        ...each.options.map( ( option ) => [ option.family.id , this.text( "update" , { name: option.family.name } ) ] ),
      ] , each.choice , ( choice ) => {
        each.choice = choice;
        const own = choice !== ClosetImport.SKIP && choice !== ClosetImport.ADD;
        try {
          const list = own ? ClosetImport.preview( each , choice , ClosetScreens.desk ) : [];
          Dom.swap( changes , list.length ? this.differences( list ) : own ? Dom.el( "div" , { class: "small" , text: this.text( "no_change" ) } ) : null );
        } catch ( error ) {
          each.choice = select.value = ClosetImport.SKIP;
          Dom.clear( changes );
          App.showError( Dom.worded( error ) );
        }
      } );
      selects.push( select );
      return this.line( each.name , this.place( each.where ),
        Dom.el( "ul" , { class: "small mb-1" , children: each.options.map( ( option ) => Dom.el( "li" , { text: [ option.family.name , reasons( option ) , this.facts( option.family ) ].filter( Boolean ).join( " · " ) } ) ) } ),
        select , changes );
    };
    return [
      this.unknown( plan ),
      this.part( "asks" , plan.asks , ask , { tone: "warning" , open: true , body: this.text( "asks_body" ) , tools: [ this.all( [ [ ClosetImport.ADD , "add_all" ] , [ ClosetImport.SKIP , "skip_all" ] ] , plan , selects ) ] } ),
      this.left( plan ),
      this.part( "changed" , plan.changed , ( each ) => this.line( each.name , this.place( each.reading.where ) , this.differences( each.differences ) ) , { open: plan.changed.length <= 20 } ),
      this.part( "new" , plan.added , ( each ) => this.line( each.name , this.place( each.where ) ) ),
    ];
  },

  checkInParts( plan ) {
    const ask = ( each ) => this.line( each.name || this.text( "no_name" ) , ClosetScreens.count( "check_ins" , each.entries.length ),
      each.options.length
        ? this.choose( this.text( "answer" , { name: each.name } ) , [ [ ClosetImport.SKIP , this.text( "skip" ) ] , ...each.options.map( ( { family } ) => [ family.id , [ family.name , this.facts( family ) ].filter( Boolean ).join( " · " ) ] ) ] , each.choice , ( choice ) => { each.choice = choice; } )
        : Dom.el( "div" , { class: "small" , text: this.text( "nobody" ) } ) );
    return [
      this.unknown( plan ),
      this.part( "unclear" , plan.asks , ask , { tone: "warning" , open: true , body: this.text( "unclear_body" ) } ),
      this.left( plan ),
      this.part( "paper" , plan.tallies , ( each ) => this.line( ClosetDays.label( each.day ) , String( each.count ) ) , { body: this.text( "paper_body" ) } ),
      this.part( "new" , plan.added , ( each ) => this.line( each.name , ClosetDays.label( each.visit.day ) + " " + ClosetDays.timeText( each.visit.at , ClosetScreens.desk.index.zone ).slice( 0 , 5 ) ) ),
    ];
  },

  copyParts( plan ) {
    const selects = [];
    const name = ( { collection , id , name: title } ) => ( collection !== "settings" ? title : id === ClosetDesk.WEBSITE_KEY ? ClosetScreens.text( "website_key_heading" ) : id === ClosetDesk.GOOGLE_SHEET ? ClosetScreens.text( "google_sheet_heading" ) : ClosetScreens.text( "setting_" + ClosetSettings.ofId( id ).path.replaceAll( "." , "_" ) ) );
    const kind = ( { collection } ) => this.text( "kind_" + collection );
    const ask = ( each ) => {
      const select = this.choose( this.text( "answer" , { name: name( each ) } ) , [ [ ClosetImport.SKIP , this.text( "keep_mine" ) ] , [ ClosetImport.ADD , this.text( "use_copy" ) ] ] , each.choice , ( choice ) => { each.choice = choice; } );
      selects.push( select );
      return this.line( name( each ) , kind( each ) , ...( each.differences.length ? [ this.differences( each.differences ) ] : [] ) , select );
    };
    return [
      plan.merged ? Dom.el( "p" , { class: "alert alert-info" , text: this.count( "merged" , plan.merged ) } ) : null,
      this.part( "different" , plan.asks , ask , { tone: "warning" , open: true , body: this.text( "different_body" ) , tools: [ this.all( [ [ ClosetImport.SKIP , "keep_all" ] , [ ClosetImport.ADD , "use_all" ] ] , plan , selects ) ] } ),
      this.left( plan ),
      ...Object.entries( plan.missing ).map( ( [ collection , list ] ) => this.part( "missing_" + collection , list , ( each ) => this.line( name( each ) , "" ) ) ),
    ];
  },

  // ---- saving ---------------------------------------------------------------

  async confirm() {
    const { desk } = ClosetScreens , { plan , turn } = this;
    const steps = ClosetImport.steps( plan , desk );
    this.state = "saving";
    const progress = this.progress( "saving" );
    const { done , error } = await ClosetImport.run( desk , steps , progress );
    // Locked meanwhile: what was saved is saved, and the file can be read again.
    if ( this.turn !== turn || ClosetScreens.desk !== desk ) return;
    this.state = "done";
    if ( done.length ) this.remember( desk , steps , done );
    this.result( done , error );
  },

  progress( key ) {
    const bar = Dom.el( "div" , { class: "progress-bar" } );
    const told = Dom.el( "p" , { attrs: { role: "status" } , text: this.text( key ) } );
    Dom.swap( Dom.get( "import-work" ) , told , Dom.el( "div" , { class: "progress" , attrs: { "aria-hidden": "true" } , children: [ bar ] } ) );
    return ( at , total ) => { bar.style.width = ( 100 * at / total ) + "%"; };
  },

  // For Undo, here and with the keys. What was undone is done again with the
  // same steps.
  remember( desk , steps , done ) {
    let saved = done;
    const shown = () => ClosetScreens.desk === desk && this.state === "done";
    Undo.record( {
      label: this.text( "undo" ),
      undo: async () => {
        const kept = await ClosetImport.undo( desk , saved );
        if ( shown() ) this.finished( kept ? this.count( "undone_kept" , kept ) : this.text( "undone" ) );
      },
      redo: async () => {
        const again = await ClosetImport.run( desk , steps );
        saved = again.done;
        if ( again.error ) throw again.error;
        if ( shown() ) this.result( saved , null );
      },
    } );
    this.action = Undo.done[ Undo.done.length - 1 ];
  },

  // The button undoes this import, whatever else was done since.
  async takeBack() {
    const at = Undo.done.indexOf( this.action );
    if ( at < 0 ) return;
    Undo.done.push( ...Undo.done.splice( at , 1 ) );
    await Undo.undo();
  },

  result( done , error ) {
    const count = ( collection , added ) => done.filter( ( each ) => each.collection === collection && ( each.before === null ) === added ).length;
    const lines = ClosetKeys.COLLECTIONS.flatMap( ( collection ) => [ [ "added" , count( collection , true ) ] , [ "updated" , count( collection , false ) ] ].filter( ( [ , number ] ) => number ).map( ( [ what , number ] ) => this.text( what + "_" + collection , { count: number.toLocaleString() } ) ) );
    const node = [ lines.length ? Dom.el( "ul" , { children: lines.map( ( line ) => Dom.el( "li" , { text: line } ) ) } ) : null ];
    if ( error ) node.unshift( Dom.el( "p" , { class: "alert alert-warning" , text: this.text( "stopped" , { reason: Dom.worded( error ) } ) } ) );
    this.finished( this.text( error ? "part_done" : lines.length ? "done" : "nothing_done" ) , ...node , done.length ? ClosetScreens.button( I18n.get( "undo.button" ) , () => this.takeBack() ) : null );
  },

  finished( text , ...more ) {
    const heading = Dom.el( "h3" , { class: "h5" , attrs: { tabindex: "-1" } , text: text } );
    const undo = more.pop();
    Dom.swap( Dom.get( "import-work" ) , heading , ...more , Dom.el( "div" , { class: "row-actions" , children: [ ClosetScreens.button( this.text( "again" ) , () => this.reset() , { tone: "primary" } ) , ...( undo ? [ undo ] : [] ) ] } ) );
    heading.focus();
  },
} );
