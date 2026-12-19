// The closet key in a link: https://.../login/<credential>#k=<closet key>.
//
// A browser never sends what follows the # to a server. This runs before
// every other script, takes the key and clears the address, so nothing that
// reads the address later (page tracking, a copied URL, Back) can see it.
const ClosetLink = {
  prefix: "#k=",
  // The key a link brought, until the closet screen saves it.
  key: "",
  // What an unlocked closet puts in the links made here (closet.js).
  share: "",
  // Called when a link is opened in a tab that is already on this page.
  onKey: null,

  take() {
    const hash = window.location.hash;
    if ( !hash.startsWith( this.prefix ) ) return false;
    window.history.replaceState( window.history.state , "" , window.location.pathname + window.location.search );
    try {
      this.key = decodeURIComponent( hash.slice( this.prefix.length ) );
    } catch ( error ) {
      this.key = "";
    }
    return this.key !== "";
  },

  // Where signing in ends up: the app, carrying the key across the page load.
  home() {
    return "/" + ( this.key ? this.prefix + this.key : "" );
  },

  // A sign-in or invite link, with the key while the closet is unlocked here.
  full( path ) {
    return window.location.origin + path + ( this.share ? this.prefix + this.share : "" );
  },

  // The line under such a link. "" where there is no closet.
  note() {
    if ( typeof Closet === "undefined" || !Closet.on ) return "";
    return I18n.get( this.share ? "closet.link_has_key" : "closet.link_no_key" );
  },
};

ClosetLink.take();
window.addEventListener( "hashchange" , () => {
  if ( ClosetLink.take() && ClosetLink.onKey ) ClosetLink.onKey();
} );
