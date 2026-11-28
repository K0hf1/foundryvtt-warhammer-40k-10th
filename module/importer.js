import {FACTIONS} from "./constants.js";

const OPTIONAL_TAGS = ['HEAVY', 'LANCE', 'INDIRECT FIRE']
export class RosterImporter {
    static async import(xml) {
        const parser = new DOMParser();
        const doc = parser.parseFromString(xml, "application/xml");
        // print the name of the root element or error message
        const errorNode = doc.querySelector("parsererror");
        if (errorNode) {
            ui.notifications.error("Could not read file: error while parsing")
        }
        // console.log(doc)
        let folder = await Folder.create({name: doc.getElementsByTagName("roster")[0].getAttribute('name'), type: "Actor"})
        let units = [...doc.querySelectorAll("force > selections > selection")]
        units = units.filter(s => ['model', "unit"].includes(s.getAttribute('type')))
        units.map(async selection => {
            try {
                await this._importUnit(selection, folder)
            } catch (e) {
                ui.notifications.error("error while importing \"" + (selection.querySelector("selection[type='model']") || selection).getAttribute('name') + "\" some items may be missing: see console for details")
                console.error(e)
            }
        })
    }

    
    static async _importUnit(xml, folder) {
        let units = xml.querySelectorAll("selection[type='model']");

        if (units.length === 0) {
            units = [xml];
        }

        for (const unitXml of units) {
            let data = {
                name: unitXml.getAttribute('name') || xml.getAttribute('name'),
                folder: folder.id,
                type: "model",
                system: {
                    stats: {}
                },
            };

            // Faction tags
            let tags = [...xml.querySelectorAll("categories category")];
            tags = tags.map(tag => tag.getAttribute('name'));

            let factionTag = tags
                .filter(value => value.startsWith("Faction:"))
                .map(s => s.slice("Faction: ".length).toUpperCase());

            factionTag = factionTag.filter(s => FACTIONS[s]);

            data.system.faction = factionTag;
            data.system.tags = Array.from(
                new Set(tags.filter(value => !value.startsWith("Faction:")))
            );

            // Find the correct XML element containing model characteristics
            const hasMovement = Array.from(
                unitXml.querySelectorAll("characteristic")
            ).some(c => c.getAttribute("name")?.toLowerCase() === "m");

            const statXml = hasMovement ? unitXml : xml;

            // Read stats safely, ignoring capitalization differences
            const getStat = (name) => {
                const characteristic = Array.from(
                    statXml.querySelectorAll("characteristic")
                ).find(c =>
                    c.getAttribute("name")?.toLowerCase() === name.toLowerCase()
                );

                if (!characteristic) {
                    throw new Error(
                        `Missing characteristic '${name}' for ${data.name}`
                    );
                }

                return characteristic.textContent.trim();
            };

            // Stats
            data.system.stats.move = getStat("M")
                .replace(/"/g, '')
                .replace("+", "");

            data.system.stats.toughness = getStat("T");

            data.system.stats.save = getStat("SV")
                .replace("+", "");

            const wounds = getStat("W");

            data.system.stats.wounds = {
                value: wounds,
                max: wounds
            };

            data.system.stats.leadership = getStat("LD")
                .replace("+", "");

            data.system.stats.control = getStat("OC");

            // Create actor
            let actor = await Actor.create(data);

            // Import rules
            let rules = Array.from(xml.children)
                .find(a => a.tagName === "rules");

            if (rules) {
                for (const rule of rules.children) {
                    await this._importItem(rule, actor);
                }
            }

            // Import abilities
            let abilities = Array.from(
                xml.querySelectorAll("profile[typeName='Abilities']")
            );

            for (const ability of abilities) {
                await this._importItem(ability, actor);
            }

            // Import weapons and nested selections
            let weapons = Array.from(unitXml.children)
                .find(a => a.tagName === "selections");

            const recursiveSelections = async (a) => {
                const nestedSelections = Array.from(a.children)
                    .find(child => child.tagName === "selections");

                if (nestedSelections) {
                    for (const child of nestedSelections.children) {
                        await recursiveSelections(child);
                    }
                    return;
                }

                await this._importItem(a, actor);
            };

            if (weapons) {
                for (const weapon of weapons.children) {
                    await recursiveSelections(weapon);
                }
            }
        }
    }


    static async _importItem(xml, actor){
        try {
            if (xml.tagName === "rule")
                await this._importRule(xml, actor)
            else if (xml.getAttribute('typeName') === "Abilities")
                await this._importAbility(xml, actor)
            else if (xml.tagName === "selection" && ["rules", "profiles"].includes(xml.firstElementChild.tagName))
                await this._importWeapon(xml, actor)
        }
        catch (e) {
            ui.notifications.error("error while importing \"" + actor.name + "\" some items may be missing: see console for details")
            console.error(e)
        }

    }

    static async _importRule(xml, actor){
        let data = {
            type: "ability",
            system : {}
        }
        data.name = xml.getAttribute('name')
        try {
            data.system.description = xml.querySelector("description").textContent
                .replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>");

            if (data.name === "Stealth") {
                await ActiveEffect.create({
                    name: data.name,
                    changes: [{
                        key: 'system.modifiers.grants.hitroll.ranged.bonus',
                        value: -1,
                        mode: 5,
                    }]
                }, {parent: actor})
            }
            if (data.name === "Lone Operative") {
                await ActiveEffect.create({
                    name: data.name,
                    changes: [{
                        key: 'system.loneOperative',
                        value: true,
                        mode: 5,
                    }]
                }, {parent: actor})
            }

            await Item.create(data, {parent: actor})
        } catch (e) {
            ui.notifications.error("error while importing ability '" + data.name + "' on actor '"+ actor.name + "', item omitted")
            console.error(e)
        }
    }

    static async _importAbility(xml, actor){
        let data = {
            type: "ability",
            system : {}
        }
        data.name = xml.getAttribute('name')
        try {
            data.system.description = xml.querySelector("characteristic[name='Description']").textContent
                .replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>");
            if (data.name === "Invulnerable Save") {
                await ActiveEffect.create({
                    label: data.name,
                    changes: [{
                        key: 'system.invulnsave',
                        //NOTE make this less fragile at some point
                        value: data.system.description.match(/(\d)+/)[1],
                        mode: 5,
                    }]
                }, {parent: actor})
                return
            }
            await Item.create(data, {parent: actor})
        } catch (e) {
            ui.notifications.error("error while importing ability '" + data.name + "' on actor '"+ actor.name + "', item omitted")
            console.error(e)
        }
    }

    
    
    static async _importWeapon(xml, actor) {
        for (const profile of xml.querySelectorAll("profile")) {
            if (!(profile.getAttribute("typeName") || "").endsWith("Weapons")) {
                continue;
            }

            let data = {
                type: "weapon",
                system: {}
            };

            data.name = profile.getAttribute("name");

            try {
                const getCharacteristic = (name) => {
                    const characteristic = profile.querySelector(
                        `characteristic[name='${name}']`
                    );

                    if (!characteristic) {
                        throw new Error(`Missing weapon characteristic: ${name}`);
                    }

                    return characteristic.textContent.trim();
                };

                // Range
                const rangeText = getCharacteristic("Range")
                    .replace(/"/g, "")
                    .replace("Melee", "0");

                data.system.range = Number(rangeText);

                if (!Number.isFinite(data.system.range)) {
                    throw new Error(`Invalid weapon range: ${rangeText}`);
                }

                // Attacks (supports dice expressions)
                data.system.attacks = getCharacteristic("A")
                    .replace(/(?:\D|^)D(\d)/, " 1D$1");

                // Weapon skill
                const skillProfile = profile.querySelector(
                    "characteristic[name='BS'], characteristic[name='WS']"
                );

                if (!skillProfile) {
                    throw new Error("Missing weapon skill characteristic (BS/WS)");
                }

                const skillText = skillProfile.textContent.trim().toUpperCase();

                data.system.skill =
                    skillText === "-" || skillText === "N/A"
                        ? 0
                        : Number(skillText.replace("+", ""));

                if (
                    !Number.isFinite(data.system.skill) ||
                    data.system.skill < 0 ||
                    data.system.skill > 6
                ) {
                    throw new Error(`Invalid weapon skill value: ${skillText}`);
                }

                // Strength
                const strengthText = getCharacteristic("S")
                    .replace("+", "");

                data.system.strength = Number(strengthText);

                if (!Number.isFinite(data.system.strength)) {
                    throw new Error(`Invalid weapon strength: ${strengthText}`);
                }

                // Armour Penetration
                const apText = getCharacteristic("AP")
                    .replace("+", "");

                data.system.ap = Number(apText);

                if (!Number.isFinite(data.system.ap)) {
                    throw new Error(`Invalid weapon AP: ${apText}`);
                }

                // Damage (supports dice expressions)
                data.system.damage = getCharacteristic("D")
                    .replace(/(?:\D|^)D(\d)/, " 1D$1");

                // Keywords
                const keywordProfile = profile.querySelector(
                    "characteristic[name='Keywords']"
                );

                const keywordText = keywordProfile?.textContent?.trim() || "";

                const tags = keywordText && keywordText !== "-"
                    ? keywordText
                        .replace(/(?:\D|^)D(\d)/, " 1D$1")
                        .replace(/\+/g, "")
                        .split(",")
                        .map(tag => tag.trim())
                        .filter(Boolean)
                    : [];

                data.system.tags = [];

                for (const tag of tags) {
                    const tagId = await this._importWTag(
                        tag,
                        xml.querySelector("rules"),
                        actor
                    );

                    if (tagId) {
                        data.system.tags.push(tagId);
                    }
                }

                await Item.create(data, { parent: actor });

            } catch (e) {
                ui.notifications.error(
                    "Error importing weapon '" + data.name +
                    "' on actor '" + actor.name + "', item omitted"
                );

                console.error("Weapon import failed:", data.name, e);
            }
        }
    }



    
    static async _importWTag(tag, rules, actor) {
        try {
            let data = {
                type: "wtag",
                system: {}
            };

            // Separate the keyword name from its numeric value
            const valueRegx = /(\D+)(\d+.*)?/;
            const match = tag.match(valueRegx);

            if (!match) {
                throw new Error(`Could not parse weapon tag: ${tag}`);
            }

            data.name = match[1].trim();

            // Extract the numeric roll value and any condition after ":"
            const rawValue = match[2]?.trim() || "";
            let condition = "";

            if (rawValue) {
                const colonIndex = rawValue.indexOf(":");

                const valueText = colonIndex >= 0
                    ? rawValue.slice(0, colonIndex).trim()
                    : rawValue;

                condition = colonIndex >= 0
                    ? rawValue.slice(colonIndex + 1).trim()
                    : "";

                if (valueText) {
                    if (!Roll.validate(valueText)) {
                        throw new Error(`Invalid roll value: ${valueText}`);
                    }

                    data.system.value = valueText;
                }
            }

            // Find the matching rule description
            for (const rule of rules?.children ?? []) {
                const name = rule.getAttribute("name").toUpperCase();

                if (
                    name === data.name.toUpperCase() ||
                    name === tag.toUpperCase() ||
                    (name.startsWith("ANTI-") &&
                        name === data.name.slice(0, "ANTI-".length).toUpperCase())
                ) {
                    data.system.description =
                        (rule.querySelector("description")?.textContent || "")
                            .replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>");
                }
            }

            // Preserve any additional keyword condition
            if (condition) {
                const escapedCondition = foundry.utils.escapeHTML(condition);

                data.system.description =
                    (data.system.description || "") +
                    `<p><strong>Condition:</strong> ${escapedCondition}</p>`;
            }

            if (!data.system.description) {
                console.warn(
                    "Could not find description for weapon tag '" +
                    data.name + "' on actor '" + actor.name +
                    "', proceeding with blank description"
                );
            }

            if (OPTIONAL_TAGS.includes(data.name.toUpperCase())) {
                data.system.optional = true;
            }

            const item = await Item.create(data, { parent: actor });
            return item.id;

        } catch (e) {
            ui.notifications.error(
                "Error importing weapon tag '" + tag +
                "' on actor '" + actor.name + "', tag omitted"
            );

            console.error("Weapon tag import failed:", tag, e);
            return undefined;
        }
    }

}