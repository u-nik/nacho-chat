package spaces

// publicMailProviders are domains under which anybody gets an address, in the spelling of the DNS. No space takes one of
// them as its own, whatever the DNS says: who has an address there says nothing about whom it belongs to
// (docs/specification.md 3.34). The list is no gate against abuse, since nobody but the provider could prove such a
// domain; it tells an owner who names one by mistake at once that it does not work.
var publicMailProviders = setOf(
	// Google, Microsoft, Yahoo, Apple, AOL
	"gmail.com", "googlemail.com",
	"outlook.com", "outlook.de", "outlook.fr", "outlook.es", "outlook.it", "outlook.at", "outlook.co.uk", "outlook.jp",
	"hotmail.com", "hotmail.de", "hotmail.fr", "hotmail.es", "hotmail.it", "hotmail.co.uk", "hotmail.nl", "hotmail.ch",
	"live.com", "live.de", "live.fr", "live.it", "live.nl", "live.at", "live.co.uk", "live.ca", "live.com.au", "msn.com",
	"passport.com",
	"yahoo.com", "yahoo.de", "yahoo.fr", "yahoo.es", "yahoo.it", "yahoo.co.uk", "yahoo.co.in", "yahoo.co.jp", "yahoo.ca",
	"yahoo.com.br", "yahoo.com.au", "yahoo.at", "yahoo.ch", "ymail.com", "rocketmail.com", "myyahoo.com",
	"icloud.com", "me.com", "mac.com",
	"aol.com", "aol.de", "aol.fr", "aol.co.uk", "aim.com",

	// Germany, Austria, Switzerland
	"gmx.de", "gmx.net", "gmx.com", "gmx.at", "gmx.ch", "gmx.eu", "gmx.org", "gmx.info", "gmx.biz", "gmx.fr", "gmx.us",
	"web.de", "email.de", "mail.de", "t-online.de", "magenta.de", "freenet.de", "arcor.de", "online.de",
	"onlinehome.de", "vodafone.de", "vodafonemail.de", "kabelmail.de", "unitybox.de", "alice.de", "alice-dsl.net",
	"o2mail.de", "o2online.de", "netcologne.de", "ewetel.net", "ewe.net", "osnanet.de", "htp-tel.de", "versanet.de",
	"lycos.de", "directbox.com", "firemail.de", "posteo.de", "posteo.net", "posteo.at", "posteo.ch", "posteo.eu",
	"posteo.org", "mailbox.org", "tuta.com", "tutanota.com", "tutanota.de", "tutamail.com", "tuta.io", "keemail.me",
	"systemli.org", "riseup.net",
	"aon.at", "a1.net", "chello.at", "drei.at", "utanet.at", "inode.at", "kabsi.at", "liwest.at",
	"bluewin.ch", "bluemail.ch", "sunrise.ch", "hispeed.ch", "swissonline.ch", "quickline.ch", "vtxmail.ch",

	// Elsewhere in Europe
	"proton.me", "protonmail.com", "protonmail.ch", "pm.me",
	"orange.fr", "wanadoo.fr", "free.fr", "sfr.fr", "neuf.fr", "laposte.net", "bbox.fr", "numericable.fr", "club-internet.fr",
	"libero.it", "virgilio.it", "tiscali.it", "alice.it", "tin.it", "tim.it", "inwind.it", "iol.it", "fastwebnet.it",
	"telefonica.net", "terra.es", "ono.com", "movistar.es", "sapo.pt",
	"ziggo.nl", "kpnmail.nl", "kpnplanet.nl", "planet.nl", "hetnet.nl", "home.nl", "xs4all.nl", "upcmail.nl", "telfort.nl",
	"telenet.be", "skynet.be", "proximus.be", "scarlet.be", "voo.be",
	"btinternet.com", "btopenworld.com", "sky.com", "talktalk.net", "virginmedia.com", "ntlworld.com", "blueyonder.co.uk",
	"tiscali.co.uk", "plusnet.com", "eircom.net",
	"telia.com", "comhem.se", "bredband.net", "spray.se", "online.no", "tdcadsl.dk", "stofanet.dk", "elisanet.fi", "luukku.com",
	"wp.pl", "o2.pl", "onet.pl", "onet.eu", "op.pl", "interia.pl", "interia.eu", "gazeta.pl", "poczta.onet.pl", "tlen.pl",
	"seznam.cz", "email.cz", "centrum.cz", "atlas.cz", "post.cz", "volny.cz", "centrum.sk", "azet.sk", "zoznam.sk",
	"freemail.hu", "citromail.hu", "indamail.hu", "abv.bg", "mail.bg",
	"mail.ru", "bk.ru", "inbox.ru", "list.ru", "internet.ru", "yandex.ru", "yandex.com", "ya.ru", "rambler.ru", "ukr.net",
	"i.ua", "meta.ua", "otenet.gr", "mynet.com",

	// Elsewhere in the world
	"comcast.net", "xfinity.com", "verizon.net", "att.net", "sbcglobal.net", "bellsouth.net", "cox.net", "charter.net",
	"earthlink.net", "optonline.net", "juno.com", "netzero.net", "mindspring.com", "roadrunner.com", "frontier.com",
	"windstream.net", "centurylink.net",
	"rogers.com", "shaw.ca", "sympatico.ca", "bell.net", "telus.net", "videotron.ca", "cogeco.ca",
	"bigpond.com", "bigpond.net.au", "optusnet.com.au", "iinet.net.au", "xtra.co.nz",
	"uol.com.br", "bol.com.br", "terra.com.br", "ig.com.br", "globo.com", "r7.com", "prodigy.net.mx", "fibertel.com.ar",
	"rediffmail.com", "sify.com", "indiatimes.com",
	"qq.com", "foxmail.com", "163.com", "126.com", "yeah.net", "sina.com", "sina.cn", "sohu.com", "aliyun.com", "139.com",
	"189.cn", "naver.com", "hanmail.net", "daum.net", "nate.com", "kakao.com", "docomo.ne.jp", "ezweb.ne.jp",
	"softbank.ne.jp", "nifty.com", "biglobe.ne.jp", "ocn.ne.jp",
	"walla.co.il", "walla.com",

	// Services everywhere, among them addresses that forward and those for a few minutes
	"mail.com", "email.com", "usa.com", "post.com", "europe.com", "consultant.com", "engineer.com", "dr.com", "inbox.com",
	"zoho.com", "zohomail.com", "zohomail.eu", "fastmail.com", "fastmail.fm", "fastmail.de", "hushmail.com", "hush.com",
	"runbox.com", "lavabit.com", "disroot.org", "startmail.com", "mailfence.com", "ctemplar.com", "skiff.com", "hey.com",
	"duck.com", "mozmail.com", "simplelogin.com", "simplelogin.co", "anonaddy.com", "addy.io", "privaterelay.appleid.com",
	"users.noreply.github.com",
	"mailinator.com", "guerrillamail.com", "guerrillamail.net", "guerrillamail.org", "sharklasers.com", "10minutemail.com",
	"yopmail.com", "yopmail.fr", "yopmail.net", "temp-mail.org", "tempmail.com", "trashmail.com", "trashmail.de",
	"trashmail.net", "wegwerfemail.de", "wegwerfmail.de", "byom.de", "spambog.com", "dispostable.com", "maildrop.cc",
	"getnada.com", "moakt.com", "mailnesia.com", "mintemail.com", "throwawaymail.com",
)

func setOf(values ...string) map[string]bool {
	set := make(map[string]bool, len(values))
	for _, value := range values {
		set[value] = true
	}
	return set
}
