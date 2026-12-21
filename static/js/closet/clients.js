// Users: find a family and edit it. Under an empty search box are today's
// check-ins and the possible duplicates, to merge.
const ClosetClients = ClosetScreens.add( {
  view: "clients",
  form: null,
  // The family in the editor, and the screen to return to after it.
  id: "",
  back: "",

  init() {
    this.search = Dom.get( "clients-search" );
    this.search.addEventListener( "input" , () => {
      // Asking for someone else puts an untouched editor away.
      if ( this.form && !this.form.changed() ) this.close( false );
      this.paintList();
    } );
    [ "clients-today" , "clients-duplicates" ].forEach( ( id ) => this.rememberOpen( Dom.get( id ) ) );
    Dom.onPress( Dom.get( "client-save" ) , () => this.save() );
    Dom.get( "client-cancel" ).addEventListener( "click" , () => this.leave() );
    Dom.get( "client-check-in" ).addEventListener( "click" , () => ClosetScreens.go( "check-in" , { family: this.id } ) );
    Dom.onPress( Dom.get( "client-delete" ) , () => this.remove() );
    Dom.onPress( Dom.get( "client-new-code" ) , () => this.newCode() );
    ClosetPass.toggle( Dom.get( "client-pass-button" ) , Dom.get( "client-pass" ) , async () => {
      const [ barcode ] = this.form.family.barcodes;
      return { site: ClosetScreens.values[ "ticket.public_url" ] , barcode: barcode , size: 300 , info: await ClosetScreens.desk.phoneInfo( this.id , barcode ) };
    } );
  },

  // Whether each part was left open is this browser's.
  rememberOpen( part ) {
    const key = "closet-open-" + part.id;
    try { part.open = window.localStorage.getItem( key ) === "1"; } catch ( error ) { /* closed */ }
    part.addEventListener( "toggle" , () => {
      try { window.localStorage.setItem( key , part.open ? "1" : "0" ); } catch ( error ) { /* not remembered */ }
      if ( ClosetScreens.desk ) this.paintPanels();
    } );
  },

  open( { family , back } ) {
    this.back = back || "";
    if ( family && family !== this.id ) this.edit( family );
    else if ( !family && this.form ) this.close( false );
    this.refresh();
    if ( !this.form ) this.search.focus( { preventScroll: true } );
  },

  refresh() {
    this.paintList();
    if ( this.form && !ClosetScreens.desk.index.family( this.id ) ) {
      this.close( false );
      this.paintList();
      App.showError( I18n.get( "errors.closet_gone" ) );
    }
  },

  clear() {
    this.close( false );
    this.search.value = "";
    [ "clients-list" , "clients-today-list" , "clients-duplicates-list" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
  },

  editing() { return this.form !== null && this.form.changed(); },

  // ---- the lists ------------------------------------------------------------

  // aside: what stands on the right.
  row( summary , aside ) {
    const { index } = ClosetScreens.desk;
    const family = index.family( summary.uuid );
    const badges = [];
    if ( family.pending || index.visitsOf( family.id ).some( ( visit ) => visit.pending ) ) badges.push( Dom.badge( ClosetScreens.text( "badge_waiting" ) , "secondary" ) );
    if ( family.data.barcodes.some( ( code ) => index.byBarcode( code ).length > 1 ) ) badges.push( Dom.badge( ClosetScreens.text( "badge_barcode" ) , "warning" ) );
    const right = Dom.el( "span" , { class: "d-flex flex-wrap justify-content-end align-items-center gap-2" , children: [ ...badges , Dom.el( "span" , { class: "text-body-secondary small" , text: aside } ) ] } );
    return ClosetScreens.pick( summary.name_string , right , () => ClosetScreens.go( this.view , { family: summary.uuid } ) );
  },

  paintList() {
    const { desk } = ClosetScreens;
    const typed = desk.barcodeIn( this.search.value );
    // The editor has the screen to itself.
    const searching = typed !== "" && !this.form;
    Dom.show( Dom.get( "clients-panels" ) , typed === "" && !this.form );
    Dom.show( Dom.get( "clients-list" ) , searching );
    if ( !searching ) {
      Dom.clear( Dom.get( "clients-list" ) );
      if ( !this.form ) this.paintPanels();
      return;
    }
    if ( typed.length < 2 ) {
      Dom.swap( Dom.get( "clients-list" ) , ClosetScreens.empty( ClosetScreens.text( "type_more" ) ) );
      return;
    }
    const cards = desk.index.byBarcode( typed ).map( ( family ) => desk.index.summary( family ) );
    const found = cards.concat( desk.search( typed , 50 ).filter( ( each ) => !cards.some( ( card ) => card.uuid === each.uuid ) ) );
    const when = ( each ) => ( each.last_check_in_date ? each.last_check_in_date + " " + each.last_check_in_time.slice( 0 , 5 ) : ClosetScreens.text( "never_came" ) );
    Dom.swap( Dom.get( "clients-list" ) , ...( found.length ? found.map( ( each ) => this.row( each , when( each ) ) ) : [ ClosetScreens.empty( ClosetScreens.text( "nobody_found" ) ) ] ) );
  },

  paintPanels() {
    const { desk } = ClosetScreens;
    const today = desk.hereToday();
    Dom.text( Dom.get( "clients-today-title" ) , ClosetScreens.text( today.length ? "today" : "today_none" ) );
    Dom.text( Dom.get( "clients-today-count" ) , today.length || "" );
    Dom.swap( Dom.get( "clients-today-list" ) , ...( Dom.get( "clients-today" ).open ? today.map( ( each ) => this.row( each , each.last_check_in_time.slice( 0 , 5 ) ) ) : [] ) );
    const groups = desk.duplicates();
    Dom.text( Dom.get( "clients-duplicates-count" ) , groups.length || "" );
    const list = Dom.get( "clients-duplicates-list" );
    if ( !Dom.get( "clients-duplicates" ).open ) return Dom.clear( list );
    // Someone else's change must not undo what was picked here.
    const now = JSON.stringify( groups );
    if ( list.children.length && now === this.groups ) return;
    this.groups = now;
    Dom.swap( list , ...( groups.length ? groups.map( ( group , at ) => this.group( group.members , at ) ) : [ ClosetScreens.empty( ClosetScreens.text( "duplicates_none" ) ) ] ) );
  },

  // ---- merging --------------------------------------------------------------

  // Kept unless someone picks another: the one that came most, then the one
  // registered first.
  keeper( members ) {
    const made = ( { uuid } ) => Date.parse( ClosetScreens.desk.index.family( uuid ).data.created_at ) || Infinity;
    return members.slice().sort( ( a , b ) => b.check_in_count - a.check_in_count || ( made( a ) === made( b ) ? 0 : made( a ) - made( b ) ) )[ 0 ].uuid;
  },

  group( members , at ) {
    const { admin } = ClosetScreens;
    const keeper = this.keeper( members );
    const rows = members.map( ( member ) => {
      const { address } = member;
      const facts = [
        member.barcodes.join( ", " ) , member.phone_number , member.email_address,
        [ address.street_number , address.street_name , address.city ].filter( Boolean ).join( " " ),
        ClosetScreens.count( "came" , member.check_in_count ),
        member.last_check_in_date && ClosetScreens.text( "last_came" , { date: member.last_check_in_date } ),
        member.created_date && ClosetScreens.text( "registered" , { date: member.created_date } ),
      ].filter( Boolean ).join( " · " );
      const keep = Dom.el( "input" , { class: "form-check-input" , attrs: { type: "radio" , name: "keep-" + at } } );
      const include = Dom.el( "input" , { class: "form-check-input" , attrs: { type: "checkbox" } } );
      keep.checked = member.uuid === keeper;
      include.checked = true;
      const choice = ( input , key ) => Dom.el( "label" , { class: "closet-inline small" , children: [ input , Dom.el( "span" , { text: ClosetScreens.text( key ) } ) ] } );
      const node = Dom.el( "div" , { class: "closet-duplicate" , children: [
        ...( admin ? [ choice( keep , "keep" ) , choice( include , "include" ) ] : [] ),
        Dom.el( "div" , { class: "closet-family" , children: [
          Dom.el( "div" , { class: "d-flex flex-wrap align-items-center gap-2" , children: [
            ClosetScreens.button( member.name_string , () => ClosetScreens.go( this.view , { family: member.uuid } ) , { tone: "link" , class: "p-0 fw-semibold text-start" } ),
            ...member.reasons.map( ( reason ) => Dom.badge( ClosetScreens.text( "reason_" + reason ) , "secondary" ) ),
          ] } ),
          Dom.el( "div" , { class: "small text-body-secondary text-break" , text: facts } ),
        ] } ),
      ] } );
      return { member: member , keep: keep , include: include , node: node };
    } );
    const box = Dom.el( "div" , { class: "closet-duplicates" , children: rows.map( ( row ) => row.node ) } );
    if ( !admin ) return box;
    const button = ClosetScreens.button( "" , () => this.merge( rows ) , { tone: "primary" , class: "btn-sm align-self-start" } );
    // The kept one is always part of it.
    const told = () => {
      rows.forEach( ( { keep , include , node } ) => {
        if ( keep.checked ) include.checked = true;
        include.disabled = keep.checked;
        node.classList.toggle( "closet-duplicate-out" , !include.checked );
      } );
      const count = rows.filter( ( row ) => row.include.checked ).length;
      Dom.text( button , ClosetScreens.text( "merge" , { count: count } ) );
      button.disabled = count < 2;
    };
    box.addEventListener( "change" , told );
    told();
    box.append( button );
    return box;
  },

  async merge( rows ) {
    const { desk } = ClosetScreens;
    const kept = rows.find( ( row ) => row.keep.checked ).member;
    const others = rows.filter( ( row ) => row.include.checked && row.member !== kept ).map( ( row ) => row.member.uuid );
    if ( !await Dom.confirm( ClosetScreens.count( "merge_confirm" , others.length , { name: kept.name_string } ) ) ) return;
    if ( !await ClosetScreens.save( "" , () => desk.merge( kept.uuid , others ) ) ) return;
    Dom.toast( ClosetScreens.text( "merged" ) , "ok" );
  },

  // ---- the editor -----------------------------------------------------------

  edit( id ) {
    let family;
    try {
      family = ClosetScreens.desk.family( id );
    } catch ( error ) {
      this.close( false );
      App.showError( Dom.worded( error ) );
      return;
    }
    this.close( false );
    this.search.value = "";
    this.id = id;
    this.form = new FamilyForm( Dom.get( "client-form" ) , { family: family , badge: Dom.get( "client-verified" ) , values: ClosetScreens.values } );
    Dom.text( Dom.get( "client-heading" ) , ClosetScreens.text( "edit_heading" , { name: family.name_string } ) );
    Dom.show( Dom.get( "client-delete" ) , ClosetScreens.admin );
    Dom.show( Dom.get( "client-new-code" ) , ClosetScreens.desk.linking() );
    // A record of a newer release is shown, not changed.
    Dom.show( Dom.get( "client-save" ) , ClosetScreens.desk.index.family( id ).readable !== false );
    Dom.show( Dom.get( "client-editor" ) , true );
  },

  // again: show the lists that were under it.
  close( again ) {
    this.form = null;
    this.id = "";
    Dom.show( Dom.get( "client-editor" ) , false );
    ClosetPass.hide( Dom.get( "client-pass-button" ) , Dom.get( "client-pass" ) );
    [ "client-form" , "client-verified" , "client-heading" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
    if ( Nav.current() === this.view && window.history.state && window.history.state.family ) ClosetScreens.mark( null );
    if ( again ) {
      this.paintList();
      this.search.focus();
    }
  },

  // Back to the check-in screen with the family there, or to the lists.
  leave() {
    const { id , back } = this;
    this.close( !back );
    if ( back ) ClosetScreens.go( back , { family: id } );
  },

  async save() {
    const { desk } = ClosetScreens;
    const { form , id } = this;
    if ( !form.changed() ) {
      Dom.toast( I18n.get( "ui.unchanged" ) , "ok" );
      if ( this.back ) this.leave();
      return;
    }
    const before = form.family , entered = form.read();
    let after;
    if ( !await ClosetScreens.save( "undo_edit" , async () => { after = await desk.update( id , before , entered ); } , () => desk.update( id , after , before ) ) ) return;
    if ( this.form !== form ) return;
    if ( this.back ) return this.leave();
    this.edit( id );
  },

  // For a lost ticket.
  async newCode() {
    const { desk } = ClosetScreens;
    const { id } = this;
    if ( !await Dom.confirm( ClosetScreens.text( "new_code_confirm" , { name: this.form.family.name_string } ) ) ) return;
    if ( ClosetScreens.desk !== desk || !await ClosetScreens.save( "" , () => desk.newLink( id ) ) ) return;
    ClosetPass.hide( Dom.get( "client-pass-button" ) , Dom.get( "client-pass" ) );
    Dom.toast( ClosetScreens.text( "new_code_made" ) , "ok" );
  },

  async remove() {
    const { desk } = ClosetScreens;
    const { id } = this;
    let record;
    if ( !await ClosetScreens.save( "undo_delete" , async () => { record = await desk.remove( id ); } , () => desk.putBack( id , record ) ) ) return;
    if ( ClosetScreens.desk === desk ) this.close( true );
  },
} );
