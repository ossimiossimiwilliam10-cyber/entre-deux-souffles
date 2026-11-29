/**
 * Capteur du micro pour « À voix haute ». Il tourne à part, dans le moteur de son du navigateur :
 * il ramène le son à 16 000 points par seconde sur une seule voie, en nombres entiers sur 16 bits,
 * et l'envoie à la page par paquets d'un quart de seconde, avec le niveau de la voix.
 * Sur demande (« vider »), il envoie aussi le dernier paquet commencé.
 */
const CIBLE = 16000;
const PAQUET = 4000; // un quart de seconde

class CapteurVoix extends AudioWorkletProcessor {
  constructor() {
    super();
    this.pas = sampleRate / CIBLE;
    this.position = 0;
    this.somme = 0;
    this.nombre = 0;
    this.paquet = new Int16Array(PAQUET);
    this.rempli = 0;
    this.energie = 0;
    this.port.onmessage = (event) => {
      if (event.data === 'vider') {
        const reste = this.paquet.slice(0, this.rempli);
        this.port.postMessage({ pcm: reste.buffer, niveau: 0, fin: true }, [reste.buffer]);
        this.rempli = 0;
        this.energie = 0;
      }
    };
  }

  process(inputs) {
    const entree = inputs[0];
    if (!entree || entree.length === 0) {
      return true;
    }
    const gauche = entree[0];
    const droite = entree.length > 1 ? entree[1] : null;
    for (let i = 0; i < gauche.length; i += 1) {
      // Moyenne des points couverts par chaque point gardé : un filtre simple contre les sifflements.
      this.somme += droite ? (gauche[i] + droite[i]) / 2 : gauche[i];
      this.nombre += 1;
      this.position += 1;
      if (this.position >= this.pas) {
        this.position -= this.pas;
        const valeur = Math.max(-1, Math.min(1, this.somme / this.nombre));
        this.somme = 0;
        this.nombre = 0;
        this.paquet[this.rempli] = valeur < 0 ? valeur * 0x8000 : valeur * 0x7fff;
        this.energie += valeur * valeur;
        this.rempli += 1;
        if (this.rempli === PAQUET) {
          const niveau = Math.sqrt(this.energie / PAQUET);
          this.port.postMessage({ pcm: this.paquet.buffer, niveau }, [this.paquet.buffer]);
          this.paquet = new Int16Array(PAQUET);
          this.rempli = 0;
          this.energie = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('capteur-voix', CapteurVoix);
