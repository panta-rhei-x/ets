export class CameraSyncRegistry {
  constructor() {
    this.groups = new Map();
  }

  get(name) {
    if (!name) {
      return null;
    }

    if (!this.groups.has(name)) {
      this.groups.set(name, {
        members: new Set(),
        state: null
      });
    }

    return this.groups.get(name);
  }
}
